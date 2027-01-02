# @ifc-lite/export

Export formats for IFClite. Writes Apache Parquet (Arrow-based internally), IFC STEP (with mutations applied), IFC5 IFCX (JSON + USD geometry), phone-ready USDZ archives (`.usdz`), Radiance daylight simulation bundles (`.rad`, `sky.rad`, `.pts`, `.rif`), and lightweight LOD0/LOD1 envelopes — all from a single parsed `IfcDataStore`.

> **glTF/GLB, CSV and JSON-LD moved to Rust.** They are now assembled by the `ifc-lite-export` crate and reached through `GeometryProcessor` in [`@ifc-lite/geometry`](https://www.npmjs.com/package/@ifc-lite/geometry); the standalone `GLTFExporter`/`CSVExporter`/`JSONLDExporter` classes were retired.

## Which exporter should I use?

| Context | Recommended way |
|---|---|
| Command line / CI | `ifc-lite export model.ifc --format csv` (or `ifc-lite schedule model.ifc --type IfcDoor --columns "Name=Name" --format md` for human-readable tables, `ifc-lite convert model.ifc --schema IFC5 --out model.ifcx` for STEP → IFC5) |
| Scripts ([`@ifc-lite/sdk`](https://www.npmjs.com/package/@ifc-lite/sdk)) | `bim.export.ifc()`. For tables, set `const refs = bim.query().byType('IfcWall').refs();` and call `bim.export.csv(refs, { columns: ['Name'] })` or `bim.export.json(refs, ['Name'])`. |
| Your own pipeline (data store) | `@ifc-lite/export`: `new StepExporter(store, mutationView).export({ schema: store.schemaVersion, applyMutations: true })`, `ParquetExporter`, `Ifc5Exporter`, `exportIfcxToStep` |
| Your own pipeline (WASM geometry) | [`@ifc-lite/geometry`](https://www.npmjs.com/package/@ifc-lite/geometry): `GeometryProcessor` instance methods `exportGlbFromMeshes` and `exportStepWithWarnings`; named exports `exportRhinoScene`, `exportCityJson`, `exportGeoParquet` |

## Installation

```bash
npm install @ifc-lite/export
```

## glTF / GLB — for the web

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';
import { selectModelMeshes } from '@ifc-lite/geometry/geometry-class';
import { renderFrameWorldMatrix } from '@ifc-lite/geometry/world-frame';

const gp = new GeometryProcessor({ enableInstancing: false });
await gp.init();
await gp.ensureExtras();

// From already-produced meshes (no re-mesh):
// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
const model = selectModelMeshes(result.meshes) // without type geometry
  .filter((m) => !notBuilt.includes(m.ifcType ?? ''));
// Meshes of a model far from zero arrive moved close to it. The matrix puts the GLB back in its place.
const glb = gp.exportGlbFromMeshes(
  model,
  /* includeMetadata */ true,
  /* lit */ true,
  /* emissive */ false,
  renderFrameWorldMatrix(result.coordinateInfo),
);
// … or straight from IFC bytes (meshes internally):
//   gp.exportGlb(bytes, true, new Uint32Array(), undefined, notBuilt.join(','))
// Omit `isolated` to disable isolation. An empty `isolated` array excludes all
// meshes and causes exportGlb to throw NO_RENDER_GEOMETRY.

// Download
if (glb) {
  const url = URL.createObjectURL(new Blob([new Uint8Array(glb)], { type: 'model/gltf-binary' }));
}
```

## CSV / JSON-LD / HBJSON - also via GeometryProcessor

```typescript
// `file` is a caller-provided File (e.g. from an <input type="file">)
const bytes = new Uint8Array(await file.arrayBuffer()); // raw IFC bytes

// CSV: mode is one of entities | properties | quantities | spatial
const csv = gp.exportCsv(bytes, 'properties');
if (!csv) throw new Error('CSV export failed');

// JSON-LD knowledge graph
const jsonld = gp.exportJsonld(bytes);
if (!jsonld) throw new Error('JSON-LD export failed');

// HBJSON (Honeybee JSON for energy simulation)
const hbjson = gp.exportHbjson(bytes, 'model');
if (!hbjson) throw new Error('HBJSON export failed');
// Each returns Uint8Array | null (null until the processor is initialized)
```

`GeometryProcessor` also exposes `exportObj`, `exportUsd`, `exportIfcx`, `exportDfjson`, `exportJson`, `exportStep`, `exportMerged`, `exportKmzFromMeshes` and `exportLandXmlTerrain` (see the [`@ifc-lite/geometry` README](https://www.npmjs.com/package/@ifc-lite/geometry)).

## IFC STEP — with mutations

Use the parsed `store` and its edited `MutablePropertyView`, named `mutationView` below. Make edits with `@ifc-lite/mutations`. This example keeps the loaded schema and wraps the exported bytes in a `Blob` for download (creating a `Blob` does not save it).

```typescript
import { StepExporter } from '@ifc-lite/export';

const result = new StepExporter(store, mutationView).export({
  schema: store.schemaVersion,
  applyMutations: true,     // default true when a view is supplied
});
for (const warning of result.stats.warnings) console.warn(warning);

// Wrap as a Blob for download or upload
const blob = new Blob([new Uint8Array(result.content)], { type: 'application/x-step' });
```

Review `result.stats.warnings` before saving. An edit that cannot be written can be left out. `schema` may also name another version (for example `'IFC4'` or `'IFC4X3'`) for a deliberate conversion (see the [Exporting Guide](https://ifclite.dev/docs/guide/exporting/)). The whole-file WebAssembly writer requires inputs smaller than 2 GiB (2,147,483,648 bytes), and smaller inputs can still exhaust memory.

### Other ways

- **In scripts:** Use `bim.export.ifc()` from [`@ifc-lite/sdk`](https://www.npmjs.com/package/@ifc-lite/sdk).
- **Without overlay edits:** Import `exportToStep` from `@ifc-lite/export`. `exportToStep(store)` returns text and defaults to the source schema. `visibleOnly` defaults to `false`. To restrict the output, pass `visibleOnly: true` and `hiddenEntityIds` with local EXPRESS IDs. `exportToStep` takes no mutation view, so it writes the parsed model without overlay edits.
- **Warnings from the Rust writer:** Initialize a `GeometryProcessor` from [`@ifc-lite/geometry`](https://www.npmjs.com/package/@ifc-lite/geometry) (and call `await processor.ensureExtras()` in a browser), call `processor.exportStepWithWarnings(bytes)`, check for `null`, inspect `warnings` and dispose the processor in `finally`. It is `exportStep` plus the list of warnings.

## Anonymized isolated export — for bug reports

`collectRelatedEntities` + `exportAnonymizedSubset` pick a seed selection,
expand it by relationship context (host, openings/fillers, type, materials,
spatial containment), and export exactly that subset with every
project-identifying signal removed — while local placement rotations and
non-orthogonal cuts survive, so a parsing/geometry bug reproduction still
reproduces:

```typescript
import { collectRelatedEntities, exportAnonymizedSubset } from '@ifc-lite/export';

const related = collectRelatedEntities(store, new Set([312])); // seed expressId(s)
const result = exportAnonymizedSubset(store, related.all);
// result.content is a Uint8Array of anonymized STEP bytes
```

Every `AnonymizeOptions` field defaults to the maximally-scrubbed direction
(names pseudonymized, `GlobalId`s regenerated, property sets dropped, owner
history and georeferencing scrubbed) — `ObjectType` and material/style names
are pseudonymized right along with everything else under the default
`pseudonymizeAllNames`, and the STEP header's `originating_system` is
blanked under the default `scrubOwnerHistory`. What stays in the file by
decision: geometry and local placement rotations/non-orthogonal cuts (only
the root placement's translation is zeroed), structural entity types,
material *assignments* (which material, just not its original name). The
header's `preprocessor_version` is the writer's own, `'ifc-lite'`, not the
source file's. That is what makes the file useful for a bug repro. See the
[Exporting
Guide](https://ifclite.dev/docs/guide/exporting/#anonymized-isolated-export)
for the full option list, including how to opt back into authored names via
`--keep-other-names`.

## Apache Parquet — for analytics

```typescript
import { ParquetExporter } from '@ifc-lite/export';

const exporter = new ParquetExporter(store);

// One .bos archive (ZIP of Parquet tables: entities, properties, quantities, …)
const bos = await exporter.exportBOS();

// …or a single table on its own
//   tableName ∈ entities|properties|quantities|relationships|strings|vertices|indices|meshes
const entities = await exporter.exportTable('entities');

// In the quantities table, Value * UnitSiScale is the size in SI units

// Parquet is columnar and compressed, so tables are much smaller than JSON
// Loadable directly from DuckDB, Polars, pandas, BigQuery, …
```

Editing via `@ifc-lite/mutations`? Pass the `MutablePropertyView` as the third constructor
argument to drop overlay-deleted entities (and every row that references one) from
the Parquet tables, include overlay-created entities in `Entities.parquet`, and
write the overlay's relationship, property and quantity edits:

```typescript
import { ParquetExporter } from '@ifc-lite/export';

const exporter = new ParquetExporter(store, geometryResult, mutationView);
```

Edits to parsed attribute values (`Name`, `Description`, `ObjectType`; a retype
is applied) and to geometry aren't reflected yet: those columns still copy the
parsed store. For STEP round-trips of attribute edits, use `StepExporter` with a
`MutablePropertyView`. `Ifc5Exporter` applies retypes and edits to `GlobalId`, `Name`
and `Description` in its entity rows.

## IFC5 IFCX — JSON + USD geometry

```typescript
import { Ifc5Exporter } from '@ifc-lite/export';

const exporter = new Ifc5Exporter(store, geometryResult, mutationView);

const result = exporter.export({
  includeGeometry: true,    // tessellated meshes as USD
  includeProperties: true,  // psets in bsi::ifc::prop:: namespace
  applyMutations: true,
  visibleOnly: false,
});

// result.content → IFCX JSON string
// result.stats   → { nodeCount, propertyCount, meshCount, fileSize }
```

Cross-schema conversion happens automatically — feed an IFC2X3 store, get IFC5 output. On the command line, convert STEP with `ifc-lite convert model.ifc --schema IFC5 --out model.ifcx`. To convert IFC5 back to STEP, use `exportIfcxToStep` (exported from this package). Use `exportParametricIfcx` from [`@ifc-lite/create`](https://www.npmjs.com/package/@ifc-lite/create) to write evaluated products to STEP.

## LOD0 / LOD1 — lightweight previews

Generate geometric previews for use in dashboards, list views, or first-paint hints. Environment-agnostic (Node, browser, server) — accepts raw IFC bytes:

```typescript
import { generateLod0, generateLod1 } from '@ifc-lite/export';

const bytes = new Uint8Array(await file.arrayBuffer());

// LOD0 — world bounding box, centroid and transform per element, JSON (no meshing)
const lod0 = await generateLod0(bytes);

// LOD1 — the model's meshes from GeometryProcessor, returned as GLB
const lod1 = await generateLod1(bytes);
//   { glb: Uint8Array, meta: { status, failedElements, mapping, ... } }

// LOD0 element IDs missing from the GLB mapping are listed in meta.failedElements.
// LOD1 tries LOD0 boxes after a meshing or GLB assembly error, except when
// a length unit is unusable. It keeps valid projects and rejects a full refusal.
// A successful fallback sets meta.fallback to 'boxes_from_lod0'.
```

## Also exported

- `StepExporter` - the class behind `exportToStep`; takes an optional `MutablePropertyView`, and `exportAsync` for map-geometry normalization
- `parseStep` / `buildSubset` / `serializeSubset` / `selectSubsetSeeds` - raw STEP subset extraction: copy a few products and their reference closure into a small standalone file
- `DemeshSession` / `applySimplifiedGeometry` - selective mesh simplification with a deferred IFC export
  If you pass an initialized processor with instancing enabled, the session meshes on the main thread so repeated parts stay in the export. Other loads keep their settings. To keep browser workers available, omit the processor or pass `new GeometryProcessor({ enableInstancing: false, gpuParametric: false })` after initialization.
- `analyzeConversionLoss` / `describeConversion` - report what a schema conversion drops or changes
- `columnsToParquet` - write plain columns as one Parquet table
- `MergedExporter` - merge several parsed models into one STEP export (also on its own entry, `@ifc-lite/export/merged-exporter`)
- `exportSectionedStep` - crop a STEP export at half-spaces (see below)
- `exportEnergyArtifact` - a complete STEP model as a Ladybug Tools document
- `tableToCsv` / `escapeCsvCell` / `guardSpreadsheetFormula` - CSV writing with spreadsheet-formula guarding
- `readXlsxWorkbook` / `selectXlsxHeaderRow` / `deduplicateXlsxHeaders` / `XlsxReadError` - bounded OOXML `.xlsx` worksheet reader supporting sheet enumeration, hidden-sheet metadata, shared/rich strings, dates, number formats, cell indentation, merged cells (`master-only` or `repeat-master`), and header-row selection; refuses files over the configured size, entry, row, column, cell, empty-cell, text, shared-string, merge, or format limits, and files with missing, cut off or contradictory content
- `escapeXlsxCellText` - keeps text such as `_x0041_` literal in a cell of a workbook you write
- `collectRelatedEntities` / `exportAnonymizedSubset` - anonymized isolated export (see above)
- `convertEntityType` / `convertStepLine` / `needsConversion` - IFC2X3 / IFC4 / IFC4X3 schema conversion helpers
- `parseGLB` / `parseGLBToMeshData` / `extractGlbMapping` - GLB round-trip readers

## GLB Import

Load an existing GLB file into a fresh initialized renderer. On failure, the caller clears or destroys its view:

```typescript
import { parseGLBToMeshData } from '@ifc-lite/export';
import type { Renderer } from '@ifc-lite/renderer';

export async function showGlb(renderer: Renderer) {
  const response = await fetch('model.glb');
  if (!response.ok) throw new Error(`GLB download failed (${response.status})`);
  const meshes = parseGLBToMeshData(new Uint8Array(await response.arrayBuffer()));
  if (!meshes.length) throw new Error('No meshes in GLB');
  if (!renderer.loadGeometry(meshes).ok) throw new Error('GPU upload failed');
}
```

## Reading `.xlsx` workbooks

`@ifc-lite/export` provides a bounded OOXML `.xlsx` reader (`readXlsxWorkbook`
and `selectXlsxHeaderRow`). `readXlsxWorkbook` inflates only the selected worksheet.
It preserves cell types, dates, shared and rich text, number formats, alignment
indentation, merged ranges and sheet visibility, and refuses files over the
configured limits with a structured `XlsxReadError`. A limit you pass must be a
whole number of 0 or more; `undefined` keeps the default. Flow nodes use a
separate ExcelJS-based `readXlsxTable` reader.

The reader takes the files that spreadsheet programs write. No value it understands
is returned wrong or left out without a message: it either refuses the file with the
code `INVALID_XLSX` or adds a line to `warnings`.

| Part | Read | Refused | Read with a warning |
| --- | --- | --- | --- |
| Workbook | Transitional and Strict form, sheets in any order, hidden sheets; chart, dialog and macro sheets are skipped | A sheet, string or format file that is declared but missing, a sheet that points to another kind of file, two sheets with one name or one file | |
| XML | Any prefix, CDATA, comments; elements of other namespaces and `extLst` are skipped, and `mc:Fallback` is used | A part that is cut off or has tags that do not match, a document type, an unknown entity in a text the reader uses, a row, cell, value or format without the namespace of the file | |
| Rows and cells | Any order, missing references | A row or cell that is given twice, a reference to another row, two values in one cell, a value that does not match the cell type | Values and formulas hidden behind merged cells, merged ranges that overlap, errors, formulas without a result |
| Numbers and dates | Built-in formats, also the East Asian and Thai ones, sections and conditions of a format | A cell format the workbook does not define, a number whose format it does not define, an invalid number or date | Numbers no date can stand for, 29 February 1900, built-in formats whose meaning depends on the language |
| Text | Shared, rich and inline text, `_xHHHH_` escapes | A string number the workbook does not have | An escape in a cell that names no character |

It is no validator: XML that is broken in ways no program writes can still be read
when the table itself is not affected.

Reading is synchronous. A workbook near the limits can take several seconds and
block the page, so call the reader in a worker when files may be large and a
page must stay responsive.

A number outside the dates of Excel (day 0 to 31 December 9999) in a cell with a
date format is read as a number, with a warning. A cell with a time-only format
gives the time as `value` and the stored number as `rawNumber`, because that
number can hold a date as well.

Cells and rows without content count against a limit of their own
(`maxEmptyCells`, 1,000,000 by default), so a sheet with large formatted blank
areas can still be read. A workbook can hold 1,000,000 shared strings
(`maxSharedStrings`). `escapeXlsxCellText` prepares text for a cell of a
workbook you write yourself: without it, a literal `_x0041_` is read back as `A`.
Some programs write such a text without that preparation, also in sheet names; the
format then says `A`, and the reader gives `A` without a warning.

```typescript
import { readFile } from 'node:fs/promises';
import { readXlsxWorkbook, selectXlsxHeaderRow } from '@ifc-lite/export';

const bytes = await readFile('model.xlsx');
// Reads the first visible sheet. Pass `sheet: 'Name'` for another one.
const workbook = readXlsxWorkbook(bytes, {
  visibleOnlyDefault: true,
  mergeMode: 'master-only',
});
for (const warning of workbook.warnings) console.warn(warning);
console.log(workbook.sheets.map((sheet) => `${sheet.name} (${sheet.state})`));
const { headers, dataRows } = selectXlsxHeaderRow(workbook);
console.log(headers, dataRows.length);
```

## API

See the [Exporting Guide](https://ifclite.dev/docs/guide/exporting/) and [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-liteexport).

IFCX geometry exports retain texture fragments and owner identity through a
versioned IFClite appearance extension, with bounded shared RGBA pixels and
optional `textureSources` containing original PNG/JPEG bytes. Unresolved images
fail explicitly. This preserves IFClite roundtrips; third-party readers must
implement the extension to recover textures. See
[IFCX texture portability](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/guide/exporting.md#ifcx-texture-portability).

`exportSectionedStep(bytes, { planes, mode: 'trim' })` crops a completed STEP
export at one or more IFC-world half-spaces (`normal · world <= offset`, Z-up,
metres). It preserves product type, GlobalId and semantic associations, replaces
crossing representations, and omits outside elements. `mode: 'whole'` retains
crossing elements in full. The operation requires the WASM runtime and leaves its
input bytes untouched. See the [export guide](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/guide/exporting.md).

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
