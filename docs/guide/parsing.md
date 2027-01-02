# Parsing IFC Files

The whole-file WebAssembly API requires each IFC source to be smaller than 2 GiB
(2,147,483,648 bytes). Smaller sources may still exhaust available memory.
`assertWasmSourceSize(byteLength)` throws `WasmSourceSizeError` at or above
`WASM_SOURCE_BYTE_LIMIT`; all three are exported by `@ifc-lite/parser`.
The parser skips whole-source WASM scans at that same boundary. Compact entity
indexes reject byte offsets or lengths outside the unsigned 32-bit range instead
of wrapping them. These checks do not raise the browser engine's capacity.

## Opening large IFC files in the web viewer

With the default **exact geometry engine**, the web viewer automatically
streams a standalone local STEP `.ifc` file at **500 MiB (524,288,000 bytes)
or larger** via OPFS and on-demand WebGPU tiles. Between 500 MiB and 2 GiB,
missing WebGPU/OPFS prerequisites fall back to the standard local admission
pipeline; at **2 GiB (2,147,483,648 bytes) or larger**, streaming is mandatory
because the whole-file WASM loader cannot accept files at that size. If you
selected the experimental retained engine, it refuses files at 2 GiB or larger
before reading them. Choose **Retry** to reopen the file with the exact engine.

A preview can appear while the viewer indexes
the rest of the file. Reopening uses a cached index while the viewer checks
the file for changes. If it detects a change, it rebuilds the index.

Use a regular browser window with WebGPU. The viewer checks the estimated
quota and tests synchronous file access in the browser's origin private file
system (OPFS) before replacing the current model. For files of 2 GiB or larger
it also asks the browser to keep the site's storage permanently, but it opens
the file whatever the answer. Without that promise the browser may delete the
cached index and tiles when space gets short or you clear the site data. A
closed model is then indexed again the next time you open it. If it happens
while the model is open, the viewer says so and offers **Retry**. A private
window may keep these files in memory or allow much less storage. If space is
low, clear unneeded cached models and free disk space. Quota estimates cannot
guarantee that later writes will succeed.

The **read-only streaming** banner identifies this mode. You can navigate,
pick elements, inspect properties on demand, hide or isolate elements, and
use sections or the clip box. Editing, clash detection, model export,
measurement snapping, and adding federated models are unavailable.
Open an extracted STEP file directly. Archives, IFCX overlays, and layer
merges do not use this route.

Files below 500 MiB keep their normal full-edit loading behavior. To force
streaming on a smaller standalone IFC, add `?perf.unbounded=1` to the viewer
URL before opening it. To keep a 500 MiB to < 2 GiB file on the full-edit
loader (for editing, export, clash detection, or federation), add the kill
switch `?perf.unbounded=0` to the viewer URL. Neither flag changes the
selected engine or disables automatic streaming at 2 GiB or larger for the
exact engine.

## Overview

IFClite supports the columnar STEP parser for IFC4-style files and the IFCX
parser for IFC5 JSON files:

| Aspect | Options |
|--------|---------|
| **Processing** | Client-side (WASM) or Server-side (Rust) |
| **Format** | IFC4 (STEP) or IFC5 (IFCX JSON) |
| **Mode** | Columnar or streaming |

```mermaid
flowchart TB
    subgraph Formats["File Formats"]
        IFC4["IFC4 (STEP)"]
        IFC5["IFC5 (IFCX JSON)"]
    end

    subgraph Detect["Format Detection"]
        Auto["parseAuto()"]
    end

    subgraph Parsers["Parsers"]
        Parser["@ifc-lite/parser"]
        IFCX["@ifc-lite/ifcx"]
        Server["Server API"]
    end

    IFC4 --> Auto
    IFC5 --> Auto
    Auto --> Parser
    Auto --> IFCX
    IFC4 --> Server

    style IFC4 fill:#6366f1,stroke:#312e81,color:#fff
    style IFC5 fill:#10b981,stroke:#064e3b,color:#fff
    style Auto fill:#f59e0b,stroke:#7c2d12,color:#fff
```

## Load STEP data without a viewer

Use `parseModel` for a validated STEP or IFCZIP input and a structured record-scan report. It accepts an `ArrayBuffer` or an exact `Uint8Array` view, including a Node Buffer; file and network I/O stay with your application.

```typescript
import { parseModel, IfcInputError } from '@ifc-lite/parser';

const response = await fetch('model.ifc');
if (!response.ok) throw new Error(response.statusText);
const bytes = await response.arrayBuffer();
try {
  const { store, report } = await parseModel(bytes, { label: 'model.ifc' });
  console.log(store.schemaVersion, store.entityCount);
  if (report.completeness !== 'complete') {
    throw new Error(`Incomplete record scan: ${report.completeness}`);
  }
} catch (error) {
  if (!(error instanceof IfcInputError)) throw error;
  console.error(error.code, error.message);
}
```

`IfcInputError.code` distinguishes `EMPTY_INPUT`, `INVALID_STEP`, `TRUNCATED_STEP`, `MISSING_DATA`, and `INVALID_ARCHIVE`. `MISSING_DATA` covers both a file with no DATA section and one whose DATA section has content but no record the parser can read; an empty DATA section is an empty model, not an error. `assertParsedEntities(store, bytes, label)` applies that second check to a store from the tolerant parser. The CLI uses the same complete-envelope validation. The existing MCP recovery loader uses `validateStepInput(bytes, label, { envelope: 'signature' })`, which only requires the legacy signature probe and preserves partial-file recovery. A terminator inside a string or comment is not a footer; unterminated lexical input is refused. These checks validate the STEP envelope, not IFC schema conformance. IFCX uses `parseAuto` or `parseIfcx` instead.

A program that only passes the bytes on, for example to an exporter in WebAssembly, can load these checks without the parser from the small entry point `@ifc-lite/parser/step-input`. It exports `validateStepInput`, `assertParsedEntities` and `plainStepModelBytes`:

```ts
import { plainStepModelBytes } from '@ifc-lite/parser/step-input';

const bytes = await plainStepModelBytes(buffer);
if (bytes === undefined) {
  // Refused, or something to report: parseModel() says what it is.
}
```

`plainStepModelBytes` scans every record, unwraps IFCZIP, and returns the STEP bytes only for a model that a full parse would accept without a refusal or a warning.

`report.completeness` describes record scanning only: `complete` means the scanner reported no refused records, `incomplete` means known records were refused or malformed, and `unknown` means the producer omitted a refusal counter or supplied an invalid count. Unknown is never promoted to complete. `oversizedIdCount` is a count or `null`; `malformedRecordDetected` is a boolean or `null`, because that scanner signal is not an exact malformed-record count. Neither a complete scan nor an empty diagnostic list certifies valid attributes, relationships, or geometry.

Existing tolerant `IfcParser.parseColumnar` behavior is unchanged. Its optional `onScanReport` callback exposes the same report without validating the envelope. Existing `onDiagnostic` string messages remain available.

`store.dropCensus` counts the records the load kept and skipped, per class. A store from `WorkerParser` carries the same census as a direct parse. When the field is absent, the counts are unknown: do not read that as "nothing was skipped".

## Client-Side Parsing

<a id="basic-parsing"></a>
### Recommended: `parseModel`

Start with [`parseModel`](#load-step-data-without-a-viewer) and check
`report.completeness` before using the returned store:

```typescript
import { expandTypes, parseModel } from '@ifc-lite/parser';

const { store, report } = await parseModel(buffer, {
  onProgress: ({ phase, percent }) => {
    console.log(`${phase}: ${percent}%`);
  },
});
if (report.completeness !== 'complete') {
  throw new Error(`Incomplete IFC scan (${report.completeness})`);
}

// Access entities by type. The index lists exact types only, and many files
// store walls as IFCWALLSTANDARDCASE, so add the subtypes with expandTypes.
const idsOf = (type: string) =>
  expandTypes([type], store.schemaVersion).flatMap((t) => store.entityIndex.byType.get(t) ?? []);
const wallIds = idsOf('IfcWall');
const doorIds = idsOf('IfcDoor');

// Access entity by ID
const entityRef = store.entityIndex.byId.get(123);

// Metadata
console.log(`Schema: ${store.schemaVersion}`);  // IFC2X3, IFC4, IFC4X3, IFC5
console.log(`Entities: ${store.entityCount}`);
console.log(`Parse time: ${store.parseTime}ms`);
```

For schema detection without building the entity store, pass the STEP bytes and
their parsed header to `detectSchemaVersion(bytes, parseSourceHeader(bytes))`.
`schemaFromIdentifier(identifier)` maps one `FILE_SCHEMA` identifier to its
family (`IFC4X3_ADD2` -> `IFC4X3`). IFC 4.4 drafts (`IFC4X4_DEV_*`,
`IFC4X4_PREVIEW_*`) read as `IFC4X3`, which 4.4 extends, and the parser reports
a `schema:` line on `onDiagnostic` for them. All three are exported by
`@ifc-lite/parser`.

### Other ways

Use these alternatives only when you need their specific behavior:

- **`IfcParser.parseColumnar`**: use for deliberate damaged-file recovery without envelope checks. It shares the columnar scan and store-building implementation with `parseModel`, which also validates the input and returns a scan report.
- **`WorkerParser`** (from `@ifc-lite/parser/browser`) — run columnar parsing in a Web Worker when a browser page must stay responsive. Like `parseColumnar` it does not check the file and returns no scan report: check the bytes with `validateStepInput` first, the store with `assertParsedEntities`, and watch `onDiagnostic` for refused records.
- **`parseAuto`** — accept mixed STEP and IFC5 (IFCX) files (see [IFC5 (IFCX) Parsing](#ifc5-ifcx-parsing)).

<a id="columnar-parsing-recommended"></a>
#### Damaged-file recovery: `parseColumnar`

Reserve `IfcParser.parseColumnar` for intentional recovery when you have already
checked the envelope and inspect `onScanReport`:

```typescript
import { IfcParser } from '@ifc-lite/parser';

const parser = new IfcParser();
const store = await parser.parseColumnar(buffer, {
  onProgress: ({ phase, percent }) => {
    console.log(`${phase}: ${percent}%`);
  },
  onScanReport: (report) => {
    if (report.completeness !== 'complete') {
      console.warn(report.completeness, report.diagnostics);
    }
  },
});
```

<a id="browser-worker-mode"></a>
#### Browser Worker Mode (`WorkerParser`)

For non-blocking parsing in the browser, `WorkerParser` runs the columnar
parser in a Web Worker. It takes a `SharedArrayBuffer` (so the same bytes can
also be handed to the geometry workers without a copy), which requires a
cross-origin-isolated page:

```typescript
import { WorkerParser } from '@ifc-lite/parser/browser';
import { assertParsedEntities, parseModel, validateStepInput } from '@ifc-lite/parser';

if (WorkerParser.isSupported()) {
  // The worker parses tolerantly and sends no scan report, so check the file here.
  // validateStepInput also unwraps IFCZIP: copy its result, not the raw file.
  const bytes = await validateStepInput(new Uint8Array(buffer), 'model.ifc');
  const sab = new SharedArrayBuffer(bytes.byteLength);
  new Uint8Array(sab).set(bytes);

  const parser = new WorkerParser();
  const controller = new AbortController();
  try {
    const store = await parser.parseColumnar(sab, {
      signal: controller.signal,
      onDiagnostic: (message) => console.warn(message), // refused records are reported here
      onProgress: ({ phase, percent }) => {
        updateProgressUI(phase, percent);
      }
    });
    assertParsedEntities(store, bytes, 'model.ifc');
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      // Cancelled — see below.
    } else {
      throw err;
    }
  }
  // The worker self-terminates after each parse. To cancel an in-flight
  // parse early, either abort `controller` or call `parser.terminate()`;
  // both terminate the worker and reject the pending promise, so `await`
  // never hangs. `controller.abort()` rejects with `signal.reason`: an
  // `AbortError` by default, but a custom `controller.abort(reason)` rejects
  // with that reason instead, so the `AbortError` check above won't match it.
  // `parser.terminate()` always rejects with an `AbortError`. Each
  // `parseColumnar` call has its own worker: aborting one call's signal
  // cancels only that parse, while `terminate()` cancels every in-flight parse.
} else {
  // Fall back to the in-process parser (no SAB / not cross-origin isolated)
  const { store, report } = await parseModel(buffer);
  if (report.completeness !== 'complete') {
    throw new Error(`Incomplete record scan: ${report.completeness}`);
  }
}
```

For an integrated geometry/parser load, both `WorkerParser.parseColumnar` and
`GeometryProcessor.processAdaptive` accept an optional `sourceFingerprint` cell.
Use a fresh 16-byte `SharedArrayBuffer` for each immutable source and pass that
same cell to both calls. Its four unsigned 32-bit words hold source length low
and high halves, hash, and readiness; initialize only the two length words before
starting either call. Never reuse a cell for another source or load. The existing
prepass worker computes the full-source key when its WASM supports that operation;
the parser uses it only if ready, otherwise it computes the same key itself without
waiting. Omitting the cell retains ordinary parsing behavior. This optimization
does not change partial/final source accessor identity or cache keys.

`WorkerParserOptions` also takes `onMemorySnapshot` (the worker's memory
snapshot when the parse completes), `trace` (a `LoadTrace` that records the
worker and hydrate spans) and `waitForEntityIndex`. With `waitForEntityIndex`,
the worker waits for `parser.setEntityIndex(ids, starts, lengths,
oversizedIdCount?, malformedRecordCount?)` instead of running its own WASM scan;
pass both counts from the geometry pre-pass so refused records stay reported.
To use a custom worker script, pass `new WorkerParser({ workerUrl })`, or
`workerUrl` in a single call's `WorkerParserOptions` (the per-call value wins).
`@ifc-lite/parser/browser` also exports `prepareSpareParser`,
`hasSpareParserWorker`, `isSpareParserWorkerWarming` and
`releaseSpareParserWorker`. A prepared spare worker is taken by the next
`WorkerParser.parseColumnar` call that has no custom `workerUrl`.

<a id="streaming-geometry"></a>
### Loading Geometry Alongside Data

Use `new GeometryProcessor({ enableInstancing: false })` with `processAdaptive`,
keep placed building parts only (`isPlacedGeometryClass`), and upload once with
`renderer.loadGeometry`:

```typescript
import { parseModel } from '@ifc-lite/parser';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

const bytes = new Uint8Array(buffer);
const { store, report } = await parseModel(bytes);
if (report.completeness !== 'complete') {
  throw new Error(`Incomplete IFC scan (${report.completeness})`);
}

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors
const notBuilt = new Set([
  'IFCSPACE',
  'IFCSPATIALZONE',
  'IFCOPENINGELEMENT',
  'IFCOPENINGSTANDARDCASE',
  'IFCVIRTUALELEMENT',
]);
const isBuilt = (mesh: MeshData) => {
  const typeName = (mesh.ifcType || store.entities.getTypeName(mesh.expressId)).toUpperCase();
  return isPlacedGeometryClass(geometryClassOf(mesh)) && !notBuilt.has(typeName);
};

const meshes: MeshData[] = [];
const geometry = new GeometryProcessor({ enableInstancing: false });
try {
  await geometry.init();
  for await (const event of geometry.processAdaptive(bytes)) {
    if (event.type === 'unitRefused') throw new Error('Unusable length unit');
    if (event.type === 'batch') {
      meshes.push(...event.meshes.filter(isBuilt));
      progressBar.value = event.totalSoFar;  // cumulative mesh count (batch events carry no percentage)
    } else if (event.type === 'complete') {
      if (event.skippedHungElements) {
        throw new Error('Geometry skipped some elements');
      }
      console.log(`Done: ${event.totalMeshes} meshes`);
    }
  }
} finally {
  geometry.dispose();
}

if (!meshes.length) throw new Error('No placed building geometry');
if (!renderer.loadGeometry(meshes).ok) throw new Error('GPU upload failed');
renderer.fitToView();
renderer.render();
```

To show a first picture while a large file loads, call
`renderer.addMeshes(event.meshes.filter(isBuilt), true)` inside each `'batch'`
event instead of collecting into `meshes` first, and stop when its `.ok` is false.
`processAdaptive` works without `SharedArrayBuffer` too. Use `selectModelMeshes` instead of
`isPlacedGeometryClass` only when explicitly showing a type library.

## On-Demand Property Extraction

Properties and quantities are extracted lazily for better performance with large files:

```typescript
import {
  parseModel,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  extractEntityAttributesOnDemand
} from '@ifc-lite/parser';

// Parse without pre-loading properties
const { store, report } = await parseModel(buffer);
if (report.completeness !== 'complete') {
  throw new Error(`Incomplete IFC scan (${report.completeness})`);
}

// Extract properties only when needed
const wallId = wallIds[0];
const psets = extractPropertiesOnDemand(store, wallId);

for (const pset of psets) {
  console.log(`Property Set: ${pset.name}`);
  for (const prop of pset.properties) {
    console.log(`  ${prop.name}: ${prop.value}`);
  }
}

// Extract quantities; an optional third native mutation view resolves current member Units.
// Unknown or deleted explicit Units retain raw magnitudes without an assumed SI basis.
const qsets = extractQuantitiesOnDemand(store, wallId);
for (const qset of qsets) {
  console.log(`Quantity Set: ${qset.name}`);
  for (const qty of qset.quantities) {
    console.log(`  ${qty.name}: ${qty.value} ${qty.type}`);
  }
}

// Extract IFC attributes
const attrs = extractEntityAttributesOnDemand(store, wallId);
console.log(`Name: ${attrs.name}`);
console.log(`GlobalId: ${attrs.globalId}`);
console.log(`Description: ${attrs.description}`);
```

To look for one set on many elements, use `createNamedSetReader(store)`. It reads
the name of a set before its members, so the other sets are not decoded. It keeps
what it decoded: make one per search and drop it.

```typescript
import { createNamedSetReader } from '@ifc-lite/parser';

const reader = createNamedSetReader(store);
for (const id of wallIds) {
  // May hold a set of another name that had to be decoded to know it: compare the name.
  const sets = reader?.propertySets?.(id, 'Pset_WallCommon') ?? [];
  console.log(sets.filter((set) => set.name === 'Pset_WallCommon').length);
}
```

It is `undefined` for a store that does not read its sets from STEP bytes, or
whose `getProperties` or `getQuantities` was replaced. It does not see unsaved
edits.

`createSourceSetReader(store, 'propertySets')`, or `'quantitySets'`, reads one
kind of set. It takes a name or a test of names, always reads the file, as
`extractPropertiesOnDemand` does without a view, and keeps no sets between
elements. The test must give the same answer each time for the same name, which
a regular expression with the flag `g` or `y` does not.

```typescript
import { createSourceSetReader } from '@ifc-lite/parser';

const read = createSourceSetReader(store, 'propertySets');
for (const id of wallIds) {
  const common = read?.(id, (name) => name.endsWith('Common')) ?? [];
  console.log(common.map((set) => set.name));
}
```

`extractAllEntityAttributes(store, wallId, { includeDisplaySkipped: true })`
includes populated attributes such as `GlobalId`, `OwnerHistory`,
`ObjectPlacement`, and `Representation` in the named attribute list. Entity
references are returned as numeric STEP IDs. Lists, such as the
`RelatedObjects` of a relationship, are not returned; to get from a part to its
type, use
`store.relationships.getRelated(id, RelationshipType.DefinesByType, 'inverse')[0]`.
Omit the option to use the default display list.

### Type-Inherited Properties

`extractPropertiesOnDemand` returns only the sets attached to the occurrence
itself. Properties defined once on the element's `IfcTypeProduct` — where
`Pset_*Common` usually lives — come from `extractTypePropertiesOnDemand`.
That extractor still returns the type name and id when the type owns no
property sets; `null` means no type can be resolved.

For a modelling session, pass its mutation view as the optional third argument
to either extractor. The read follows current `HasPropertySets` and
`IfcRelDefinesByProperties` records, including raw authored properties, edited
members and deleted relationships. Without a view, extraction reads the saved
model. SDK `bim.properties()` and `bim.typeProperties()` use the session view
automatically, including explicitly empty type names.

For a single value, look only in sets with the name you want, such as
`Pset_WallCommon`: [first all such sets on the element, then those on its type](developer-workflows.md#edit-a-copy-and-verify-it).
Do this separately for each property so you know whether the value came from
the element or its type and can detect duplicate or conflicting entries.

Use `mergeInheritedPropertySets(own, inherited)` for a display grouped by set,
with the sets from `extractPropertiesOnDemand` first and those from
`extractTypePropertiesOnDemand(store, wallId)?.properties ?? []` second:

- IFC inherits per property, not per property set. Where both sides define the same property in a set of the same name, the occurrence wins; properties that only the type's set has are added to it.
- In 20.1.0, it checks each occurrence set row separately, so if an element has two sets of the same name and only the second defines a property, the first row still receives the type's value.
- An inherited set whose name the occurrence does not use is appended as-is.
- Neither input array is mutated, so cached extractor results stay reusable.

### How On-Demand Works

```mermaid
sequenceDiagram
    participant App
    participant Parser
    participant Store
    participant Source

    App->>Parser: parseModel(buffer)
    Parser->>Store: Build entity index
    Parser->>Store: Build on-demand maps
    Note over Store: entityId -> [psetIds]
    Parser-->>App: { store, report } (no properties yet)

    App->>Store: extractPropertiesOnDemand(store, wallId)
    Store->>Store: Lookup psetIds for wallId
    Store->>Source: Parse pset entities from buffer
    Store-->>App: PropertySet[]
```

## IFC5 (IFCX) Parsing

IFClite natively supports the new IFC5 JSON-based format with ECS composition and USD geometry.

### Format Detection

```typescript
import { parseAuto } from '@ifc-lite/parser';
import { detectFormat } from '@ifc-lite/ifcx';

// Auto-detect and parse
const result = await parseAuto(buffer);

if (result.format === 'ifcx') {
  // IFC5 file: parsed data lives under result.data, meshes at the top level
  const { entities, spatialHierarchy } = result.data;
  const meshes = result.meshes;
} else {
  // IFC4 STEP file: the IfcDataStore is result.data
  const store = result.data;
}

// Or detect format manually
const format = detectFormat(buffer);  // 'ifc', 'ifcx', 'glb', '3dm', or 'unknown'
```

### `.ifcZIP` Containers

`parseAuto` (and every built-in loader — CLI, MCP, the viewer) transparently
unwraps the buildingSMART `.ifcZIP` container format: a zip archive wrapping
a single `.ifc`/`.ifcxml` file. Feed it the zip bytes directly — no manual
unzip step needed. `parseAuto` itself reads only STEP and IFCX, so an archive
holding an `.ifcxml` entry unwraps and then throws `Unknown file format`:

```typescript
import { parseAuto, unwrapIfcZip } from '@ifc-lite/parser';

// parseAuto detects and unwraps .ifcZIP automatically
const result = await parseAuto(zipBuffer);

// Or unwrap explicitly (a no-op for a non-zip buffer)
const ifcBuffer = await unwrapIfcZip(zipBuffer);
```

`unwrapIfcZip` returns only model bytes. `unwrapIfcZipView(view)` does the same
for a `Uint8Array` or Node `Buffer` view. A non-zip view that spans its whole
backing buffer is returned without a copy; a non-zip sub-range view is copied
into a buffer of exactly its length. Generic extraction rejects models over
4 GiB and, before loading ZIP metadata, refuses more than 4096 entries, a
central directory over 16 MiB, central-directory extra fields or local file
names over their 1 MiB and 16 MiB totals, and ZIP64 sizes or offsets of 4 GiB
or more. It also refuses entries whose declared size disagrees with their
data, entries of 2 GiB or more, offsets of 2 GiB or more, multi-volume ZIP64
archives and ZIP64 extensible data, none of which the ZIP reader can extract.
For textured archives, call `unwrapIfcZipWithResources`: its `resources` map resolves PNG/JPEG images by
lowercased basename (first entry wins), while `originalResources` preserves
each archive path using the same byte arrays. `modelPath` identifies the IFC
entry; keep that path and the original image paths when repackaging a model
whose texture references are relative. Non-zip input returns empty resource
maps and no `modelPath`. Image extraction applies per-entry and aggregate
size/count limits. `resourcesIncomplete` is true when those budgets omit at
least one image, or when an image is skipped because its size metadata is
unreadable, its data does not match its declared size, or its buffer cannot be
allocated; a portable exporter must report this rather than claim all
resources were preserved. Other resource formats are not extracted.

An archive with zero or more than one `.ifc`/`.ifcxml` entry throws rather
than guessing which one to load.

### Federated path aliases

The federated path index caches hierarchical aliases across all roots up to
65,536 child edge attempts or 4,194,304 UTF-16 code units of path text.
When `pathIndex.getStats().hierarchicalTruncated` is true, reading an entry’s
`hierarchicalPaths` computes its complete alias list on demand. To bound
expansion, a request exceeding 262,144 reverse edge attempts or 16,777,216
UTF-16 code units raises a `RangeError` instead of returning a partial list.
Direct lookup with `pathIndex.resolvePath(path)` remains available.

A node may have slashes in its own path, such as `/wall`. A layer entry whose
path is made of child names, such as `wall/Window` where that child is the node
`win`, is left out with a warning, because it would replace `win` in every
reference to `wall/Window`. Use the path of the child itself, or give the entry
a class if it is a node of its own.

Composition follows explicit child names iteratively, bounded by the number
of segments in the input. Repeated inherited steps reuse the resolved child.
Both standalone and federated readers recheck inheritance aliases before
resolving child links. Federation checks the children available after
depth-limited inheritance and removal masks, rebuilding inherited fields
from the authored layers when a target changes. If the aliases do not
stabilize within 16 passes, either reader raises a `RangeError` with `IFCX inheritance alias reconciliation limit exceeded`.

Each uncached target separately allows 65,536
template edge inspections and nested alias expansions combined. Exceeding
that budget raises a `RangeError` with `IFCX path resolution work limit exceeded`
so callers can distinguish exhaustion from an explicit child removal.

### Limits of files with parametric data

An IFCX file that holds [ifcx-param](https://github.com/LTplus-AG/ifcx-param)
data has to stay within the
[limits of ifcx-param](https://github.com/LTplus-AG/ifcx-param/blob/main/spec/limits.md),
and so does every file that is composed with one. `parseIfcx`,
`parseFederatedIfcx` and `addIfcxOverlay` check the bytes before they parse them,
and throw an `IfcxIntakeError` for any of the following violations.

| `code` | Requirement or maximum |
|--------|-------------------------|
| `limitFileBytes` | 500,000,000 bytes |
| `fileEncoding` | Valid UTF-8 without a leading byte order mark |
| `limitStructure` | 1,000,000 entries in `data`, 10,000,000 attributes, 64 levels of nested JSON |
| `limitMesh` | 1,000,000 points in one mesh, 50,000,000 in all |
| `limitEmbedded` | 4 MiB in one embedded definition or mesh, 64 MiB in all |
| `limitJsonDepth` | 600 levels in an embedded mesh |
| `duplicateMember` | one member of each name in an object |

The checks apply to every file in a stack if any file contains the literal text
`ifcxparam::`, even in a note. An escaped attribute name can trigger the checks
after parsing. A standalone file without parametric data keeps its existing behavior.

The reader checks file size first, then encoding, then structure and duplicate names.
Supply raw bytes to check encoding. When passing decoded strings, the caller is
responsible for checking the original encoding.

`exportIfcxToStep` and the CLI commands `convert` and `layer` follow the same rules.
The checks do not yet cover `seedFromIfcx` in `@ifc-lite/collab`, the layer registry
in `@ifc-lite/collab-server` or objects passed to `exportIfcxToStep` after parsing.

To read files with your own parser, pass all files of a stack to `readIfcxStack`.
The callback must return the parsed file itself.

```typescript
import { readIfcxStack, parseIfcxJson, type IfcxFile } from '@ifc-lite/ifcx';

const files = readIfcxStack(
  [{ content: bytes, label: 'IFCX file "a.ifcx"' }],
  ({ content }) => parseIfcxJson(new TextDecoder().decode(content)) as IfcxFile,
);
```

### Direct IFCX Parsing

```typescript
import { parseIfcx } from '@ifc-lite/ifcx';

const result = await parseIfcx(buffer, {
  onProgress: ({ phase, percent }) => {
    console.log(`${phase}: ${percent}%`);
  }
});

// IFC5 uses ECS (Entity-Component-System) composition
console.log(`Entities: ${result.entityCount}`);
console.log(`Meshes: ${result.meshes.length}`);

// Pre-tessellated USD geometry
for (const mesh of result.meshes) {
  console.log(`Entity #${mesh.expressId}: ${mesh.ifcType}`);
  // mesh.positions, mesh.normals, mesh.indices ready for GPU
}

// Same data structures as IFC4
console.log(`Schema: ${result.schemaVersion}`);  // 'IFC5'
console.log(`Parse time: ${result.parseTime}ms`);
```

A node is read as a type, such as `IfcValveType`, and not as an occurrence when
its class has a type class in the IFC schema and one of these holds:

- another node of that class inherits it through the matching edge (`valveType`
  for `IfcValve`),
- it states `ifcxparam::row` or `ifcxparam::catalog` of its own and no type, as a
  catalog entry nothing uses yet does.

A node whose class already is a type class is a type too. Types are related to
their occurrences by `IfcRelDefinesByType` and are not in the spatial tree.

The stored inputs of a parametric object are read as one property set,
`IfcxParam_Values`, on the type and on each occurrence. The occurrence shows the
type's values with its own over them. Numbers are SI and carry an IFC measure
type when the file embeds the pinned definition; a temperature difference has
none, because IFC's temperature measure is absolute. Other `ifcxparam::` keys
are not properties. The set is read-only: `MutablePropertyView` and the MCP
draft layer tools refuse to change it, since a changed input needs the object to
be evaluated again. If a layer states the same set itself, in any form, the
stored inputs win. `Ifc5Exporter` keeps the parametric data of an object the
session did not change (see [the export guide](exporting.md#ifc5-ifcx-export)).
For any other one, `Ifc5Exporter` with `onlyKnownProperties: false` and
`IfcxWriter`, which writes no parametric data, put these values under a `user::`
prefix, so their file reopens with an ordinary, editable
`User IfcxParam_Values` set.

Express ids are given in document order, so an entity can get another id when
the document changes. An application that reads a changing document again and
holds selections or meshes by id passes the ids given so far as `knownIds`:

```typescript
import { parseIfcx } from '@ifc-lite/ifcx';

const knownIds = new Map<string, number>();
async function read(buffer: ArrayBuffer) {
  const result = await parseIfcx(buffer, { knownIds });
  for (const [path, id] of result.pathToId) knownIds.set(path, id);
  return result;
}
```

A known path keeps its id, and every other entity gets a number above all of
them, so the id of a deleted entity is not given out again. The parser throws a
`RangeError` for an id that is given twice or is not a whole number from 1 to
2147483647. `parseFederatedIfcx` takes the same option.

To refresh stale parametric bodies in a browser, pass an evaluator to
`parseIfcx`, `parseFederatedIfcx`, or `addIfcxOverlay`:

```typescript
import { parseIfcx } from '@ifc-lite/ifcx';
import { createIfcxEvaluator } from '@ifc-lite/param-runtime';

const evaluator = createIfcxEvaluator();
try {
  const result = await parseIfcx(buffer, {
    evaluator,
    onParamDiagnostic: diagnostic => console.warn(diagnostic),
  });
  console.log(result.meshes.length);
} finally {
  evaluator.dispose();
}
```

The worker starts on the first stale body it can evaluate. If the definition
is unavailable or evaluation fails, the parser reports a diagnostic and
keeps the stored geometry. Reuse the evaluator across parses to reuse its
worker. A worker that times out or crashes is replaced on the next request. A
failed worker start, or a definition whose evaluation killed the worker, fails
at once for `retryAfterMs` (default 30 seconds) and is retried after that.

The evaluator gets the nodes of an occurrence and the definitions, data packages
and supplied meshes the file embeds. It checks the stored values before it
evaluates: a value of the wrong kind, or values that no row of the catalog has,
report `failed` with the code of ifcx-param, such as `valueType` or `rowNoMatch`,
and the stored geometry stays.

To use the embedded documents yourself, pass `onEmbeddedDocuments` to `parseIfcx`,
or call `embeddedDocuments` with a composed scene. Both give the canonical text of
each definition, data package and mesh.

An evaluation that needs too much is `pending`, which is no error of the file:

| Watchdog | Value | Option of `createIfcxEvaluator` |
|----------|-------|---------------------------------|
| Time for one occurrence | 30 s | `requestTimeoutMs` |
| Time for all occurrences of a file | 120 s | `fileTimeoutMs` |
| Start of the worker | 120 s | `startTimeoutMs` |
| Memory one evaluation adds, without its bake | 384 MiB | none |

The bake and its boolean operations have no memory watchdog. The output limit of
ifcx-param and the operation budget of the geometry kernel bound them.

To evaluate one occurrence with other values after the parse, set
`retainParametric`. The result then has `parametric`, or nothing when the file has
no parametric occurrence:

```typescript
import { parseIfcx } from '@ifc-lite/ifcx';
import { createIfcxEvaluator } from '@ifc-lite/param-runtime';

const evaluator = createIfcxEvaluator();
const { parametric } = await parseIfcx(buffer, { retainParametric: true });
for (const expressId of parametric?.expressIds ?? []) {
  const occurrence = parametric?.occurrence(expressId);
  if (!occurrence?.own.has('width')) continue;
  // Keep the other values stated by this occurrence and change only its width, in metres.
  const own = Object.fromEntries([...occurrence.own].map(id => [id, occurrence.values[id]]));
  const result = await parametric?.evaluate(expressId, { ...own, width: 0.9 }, evaluator);
  if (result?.status === 'ok') console.log(result.meshes.length);
}
evaluator.dispose();
```

`evaluate` leaves the parse result and file unchanged. Pass the full set of values
the occurrence should state. Omitted inputs inherit the type value or use their
default. Undeclared inputs fail the preview. Overriding a type-only input reports
`failed` with `typeOverride`.

The per-file limits of ifcx-param, such as 100,000 instances, count over all
occurrences of a parse. Occurrences are evaluated in the order of their paths, so
a per-file limit leaves the same ones `pending` each time. The watchdogs depend on
the computer, and a worker that had to be replaced counts the limits from the start.

For typed parametric occurrences, the reader checks authored input ownership
before comparing input hashes. After those checks, a derived stamp that is
present but is not a JSON object reports `invalidStamp`. With a valid pin,
an empty stamp (`ifcxparam::derived` set to `{}`) reports `outputDigest` because
the digest map is missing. A valid stamp with `outputDigest: {}` can describe
a conditional bake that emitted no children. Required envelopes still apply.
An inheritance cycle or a truncated inherited input reports `unverified` with
that code and keeps the stored geometry without dispatching an evaluator.
Two inheritance branches carrying a single ancestor’s input share one
authored opinion when the reader checks a stored bake. Separate authors conflict
even when their values match. An evaluation is stricter: ifcx-param refuses a
value that two branches supply, also from a single ancestor, with
`inheritsConflict`, and inheritance more than 8 edges deep with `unsupported`.
Both report `failed` and keep the stored geometry.
A forbidden type override or conflicting inherited
input produces an invalid diagnostic and keeps the stored geometry. The reader
also checks v1 output markers, content digests and node paths. Unlisted meshes in the
occurrence’s geometry, including meshes nested below a listed output, produce
an `outputDigest` diagnostic. This includes a mesh on the occurrence itself.
A baked child's digest covers its authored template reference and its own
null attribute masks, even though those masks disappear from the visible
attribute map. If the template
supplies or masks the mesh, transform, visibility, diffuse color or opacity, the digest
cannot verify those inherited values. The reader reports `unverified` with that
code and keeps the stored geometry without evaluation.
The same applies to inherited USD removal masks and missing or cyclic
baked templates, even when the child
owns its mesh. The missing information could affect placement or visibility.
A child IfcProduct owns its own geometry. A representation entity remains
part of its owner's geometry. Stamps without a language still undergo output
and profile checks. They may also have separate unmarked, unclassified leaf
details outside Body and Clearance.

Use `bakeProfileDigest(definition, profile)` from `@ifc-lite/ifcx` to compute the
digest for a pinned definition and the project's `ifcxparam::bakeProfile`.
Pass `undefined` for a project without a profile. For a 1.0 record, a missing
digest leaves freshness unverified. Regenerate the bake from the inputs before
product export. See [migration steps](parametric-products.md#migrate-a-stored-bake).
The optional `missingMaterials` array identifies material references with no
node in the loaded layers. These warnings leave the stored values intact.

The evaluator receives the applicable representation names. A nested definition
can need names the root does not declare. The effective profile includes Body even when
omitted and includes requested Clearance only when declared. A stored bake
can omit Body or a conditional envelope that emitted no geometry. The stamp
lists emitted children only, so their absence alone cannot establish a
profile change. Each requested unconditional envelope needs its own named mesh.
If two projects request different effective profiles for a shared occurrence,
the reader reports `profileConflict`
and retains its stored geometry without evaluation. The same applies when
a refresh requires choosing between distinct authored lists, even if both
resolve to the same effective profile. A changed definition
dependency reports stale. A detected profile change triggers evaluation
when an evaluator is available and reports stale otherwise. Before replacing
geometry for either an input or a profile change, the reader compares the
returned representation identifiers with the effective profile. When the
evaluator supplies records, the reader also checks each named envelope and
each representation’s material partition against the returned meshes.
An envelope list excludes extra clearance meshes even when representation
records are unavailable. A mismatch reports `failed` with code `profile`
and keeps the stored meshes. An empty
mesh list can clear the bake when the evaluator explicitly returns an empty
`records.representations` object and omits `records.envelopes`. An explicit
empty envelope map is invalid. For input-only refreshes with a changed source
hash, evaluators may omit both fields and return an empty mesh list for either
v1 or unversioned stamps. Evaluators can also express an empty Body or Body part
(such as `Body.frame`) with zero-length position and index arrays. A matching stored Body with empty points
and indices stays current on reopen. An empty mesh cannot satisfy a
required clearance envelope. Non-type edges
contribute to the stored input hash but cannot supply typed values for
evaluation. A stale template-only value reports `stale` instead of dispatching
an incomplete request. An explicitly unsupported stamp language reports
`unverified` and prevents evaluation. In both cases the reader keeps the
stored geometry.

Each occurrence reports at most one status, and at most one fault of its stored
ports beside it. An occurrence whose stamps and digests match its inputs reports
`unverified` without a code, because matching stamps do not show that the geometry follows from the inputs. With a code, a
check could not finish: `unverified` for the cases above, or `limitMesh` for a
baked mesh of more than 1,000,000 points (50,000,000 in one file). A record may name
the data packages its definition pins by table name and digest. A different
package, a nested definition or a supplied mesh leaves the record `unverified`
with code `unverified`. An occurrence the evaluator refreshed is current and reports nothing. If the evaluator finds
the same source hash but other geometry, the stored geometry stays and the
occurrence reports `unverified` with code `outputDigest`. A bake whose digests do
not match is `invalid`, also when the file does not hold its definition or
another check could not finish. Baked geometry without a derived record is
checked against its own marker, and is `invalid` on a node with a pin.

A derived record of language `ifcx-param/1.0` may only hold the members the
language gives it, each with its kind of value. Any other record is `invalid`
with code `invalidStamp`, and `pointer` names the member at fault. The stored
geometry stays. ifcx-param calls a missing member an error too. ifc-lite reports
such a record as `unverified`, and can still evaluate the occurrence. The same
holds for a record without ports whose definition, embedded in the file, declares
some, and for one with ports whose definition declares none.

The connection points in a record, its `ports`, are checked against the record's
`portsDigest`, also when the definition is not in the file. A port with a wrong or
missing member reports `portShape`, and ports whose digest differs or is missing
report `portDigest`. Such an occurrence is reported twice, once for its ports and
once for its status, because a fault in the ports changes neither the geometry nor
its evaluation. Do not connect objects by the ports of such a record. The digest
finds accidental edits only: it does not show who wrote the record. The ports of
a record of another language, and of a node without a class, are not checked.

The parse result exposes these reports in `paramDiagnostics`. When a stored
bake fails its output digest check, the reader puts its meshes in
`displayOnlyMeshes`. The viewer shows those meshes with a warning. The
ordinary `meshes` array excludes them, so geometry analysis and model exports
use only the remaining meshes. A bake reported as `unverified` retains its
place in the ordinary mesh array. Layer publishing and collaboration layer
merges keep the original layer and report the affected paths.

Type nodes are not placed objects, so the reader does not draw their geometry.
A type node is a node with an IFC type class (`IfcValveType`), a node that an
occurrence inherits through the edge named after its class (`valveType` for
`IfcValve`), a classless node that another classless node inherits through a
`*Type` edge, or a node with its own `ifcxparam::row` or `ifcxparam::catalog` and
no `*Type` edge. An element whose class has no type class in IFC stays an
element. A `StandardCase` class has the type class of its base. This holds for files without `ifcxparam::` keys too. Occurrences still
draw the geometry they inherit, also when only their type lists them. A type node
that carries a derived record or baked children is `invalid`.

### IFC5 Features

| Feature | Description |
|---------|-------------|
| **ECS Composition** | Entities composed from components (attributes) |
| **USD Geometry** | Pre-tessellated meshes (no WASM triangulation needed) |
| **Layer Semantics** | Multiple nodes at same path merge (later overrides) |
| **Namespace Attributes** | Properties prefixed with namespace (e.g., `bsi::ifc::prop::`) |
| **JSON Format** | Human-readable, streamable |

### IFC5 Data Model

`parseIfcx` returns the same columnar tables as the STEP parser
(`EntityTable`, `PropertyTable`, `QuantityTable`, `RelationshipGraph`,
`SpatialHierarchy`), plus IFCX-specific path mappings:

```typescript
import { parseIfcx } from '@ifc-lite/ifcx';

const result = await parseIfcx(buffer);

// Columnar entity table
const { entities } = result;
for (const id of entities.expressId) {
  console.log(`Entity #${id}: ${entities.getTypeName(id)}`);
  console.log(`  GlobalId: ${entities.getGlobalId(id)}`);
  console.log(`  Name: ${entities.getName(id)}`);
  console.log(`  Has geometry: ${entities.hasGeometry(id)}`);
}

// Pick an element to inspect (first IfcWall in the table)
const wallId = result.entities.expressId.find(
  (id) => result.entities.getTypeName(id) === 'IfcWall',
)!;

// Property sets for an element (namespace-prefixed names)
for (const pset of result.properties.getForEntity(wallId)) {
  console.log(`PropertySet: ${pset.name}`);
  for (const prop of pset.properties) {
    console.log(`  ${prop.name}: ${prop.value}`);
  }
}

// Spatial hierarchy
const hierarchy = result.spatialHierarchy;
console.log(`Project: ${hierarchy.project.name}`);

// Element-to-storey lookup
const storeyId = hierarchy.elementToStorey.get(wallId);

// IFCX path <-> express ID mappings
const path = result.idToPath.get(wallId);
const id = result.pathToId.get(path);
```

On a STEP store (`IfcDataStore.spatialHierarchy`, whether built by the parser,
a worker or the server), `spatialHierarchy.getContainingSpace(elementId)` reads
the live canonical containment index. It resolves a directly contained element or aggregated
descendant to its nearest containing space, and reflects authored containment
changes and Undo without rebuilding the hierarchy. The IFCX hierarchy above
checks direct space membership only.

## Server-Side Parsing

For production deployments, use the server for parallel processing and caching:

```typescript
import { IfcServerClient } from '@ifc-lite/server-client';

// The native binary listens on 8080 unless PORT is set. Port 3001 is the Docker host mapping (`-p 3001:8080`) or an explicit PORT=3001.
const client = new IfcServerClient({
  baseUrl: 'http://localhost:8080'
});

// Parquet format (much smaller than JSON; see the Performance guide)
const result = await client.parseParquet(file);

// Streaming for large files (onBatch callback fires per geometry batch)
await client.parseParquetStream(file, (batch) => {
  // batch.meshes are server MeshData (snake_case fields like express_id);
  // the Server Guide shows how to map them for the renderer and which to leave out.
  console.log(`Batch ${batch.batch_number}: ${batch.meshes.length} meshes`);
});
```

See the [Server Guide](server.md) for complete server documentation.

### Native Rust decoder scratch buffers

For repeated native decoding, caller-owned scratch vectors can be reused with
`EntityDecoder::get_entity_ref_list_fast_into(entity_id, &mut ids)` and
`get_polyloop_coords_cached_into(entity_id, &mut coords)`. Each replaces the
buffer contents and returns `Some(())` on success or `None` with an empty buffer
on failure. The reference-list helper preserves authored order and duplicates;
an item that is not exactly one reference (an ID above `u32::MAX` included)
refuses the whole list, and an empty list is also `None`. The PolyLoop helper preserves coordinate order
and rejects the whole loop for missing or oversized point references; points
already resolved remain in the decoder's existing point cache even on failure.
Both retain the behavior of their allocating convenience accessors. The caller
controls scratch-vector lifetime; reuse does not promise physical memory release.

## Parse Options

```typescript
import type {
  EntityScanReport,
  IfcDataStore,
  PreScannedEntityIndex,
  WasmScanApi,
} from '@ifc-lite/parser';

interface ParseOptions {
  // Progress callback
  onProgress?: (progress: { phase: string; percent: number }) => void;

  // Diagnostic message callback
  onDiagnostic?: (message: string) => void;

  // Record-scan coverage report (the same report parseModel returns)
  onScanReport?: (report: EntityScanReport) => void;

  // Optional IfcAPI instance for WASM-accelerated entity scanning
  wasmApi?: WasmScanApi;

  // Yield budget for large incremental parses (higher finishes faster with longer main-thread slices)
  yieldIntervalMs?: number;

  // Keep property-set containers indexed but defer individual property/quantity atoms
  deferPropertyAtomIndex?: boolean;

  // Opt in to lazy index shapes for out-of-core loads: with pre-pass columns,
  // byType becomes a LazyByTypeMap (and, through WorkerParser, the on-demand
  // relationship maps LazyPackedIdListMaps). Default false: plain Maps.
  lazyIndexes?: boolean;

  // Skip worker-based entity scanning and stay in-process
  disableWorkerScan?: boolean;

  // Called when spatial hierarchy is ready, before property/association parsing completes
  onSpatialReady?: (partialStore: IfcDataStore) => void;

  // Pre-built entity index from another worker (e.g. the streaming geometry pre-pass)
  preScannedEntityIndex?: PreScannedEntityIndex;
}
```

```typescript
import { parseModel } from '@ifc-lite/parser';

const { store, report } = await parseModel(buffer, {
  deferPropertyAtomIndex: true,
  onProgress: ({ phase, percent }) => console.log(`${phase}: ${percent}%`)
});
if (report.completeness !== 'complete') {
  throw new Error(`Incomplete record scan: ${report.completeness}`);
}
```

Tessellation and geometry quality are configured on the `GeometryProcessor`,
not on `parseModel()` or `parseColumnar()`.

## IfcDataStore Structure

```typescript
interface IfcDataStore {
  // Metadata
  fileSize: number;
  schemaVersion: 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';
  entityCount: number;
  parseTime: number;

  // Raw source (for on-demand parsing): an accessor over the bytes, not a resident Uint8Array
  source: import('@ifc-lite/parser').IfcSourceBytes;

  // Entity index
  entityIndex: {
    byId: import('@ifc-lite/parser').EntityByIdIndex; // expressId -> EntityRef (a Map or a CompactEntityIndex)
    byType: Map<string, number[]>;     // type -> [expressId, ...]
  };

  // Columnar tables
  strings: StringTable;                 // Deduplicated strings
  entities: EntityTable;                // Entity metadata
  properties: PropertyTable;            // Pre-computed (or empty for on-demand)
  quantities: QuantityTable;            // Pre-computed (or empty for on-demand)
  relationships: RelationshipGraph;     // Relationship edges

  // Spatial structures
  spatialHierarchy?: SpatialHierarchy;
  spatialIndex?: SpatialIndex;

  // On-demand maps
  onDemandPropertyMap?: Map<number, number[]>;   // entityId -> [psetId, ...]
  onDemandQuantityMap?: Map<number, number[]>;   // entityId -> [qsetId, ...]
}
```

Source-empty server stores can provide `resolvedClassifications`, an optional map from entity express IDs to `ClassificationInfo[]`. `extractClassificationsOnDemand` combines the entity's rows with those inherited through `IfcRelDefinesByType`, using the relationship graph to confirm classification associations. The server derives classifications and relationships from the same immutable IFC input. Repeated relationships may produce multiple resolved rows for one deduplicated graph edge. When resolved rows are absent, the parser returns unresolved markers instead of certifying classification attributes. Source-bearing stores decode classification references from their IFC bytes and memoize each shared reference per store and overlay revision. Replacing source bytes or editing the overlay invalidates the decoded-reference cache; callers still receive independent result objects.

`IfcDataStore.lengthUnitSource` says where `lengthUnitScale` came from:
`'declared'` when the first `IFCPROJECT`'s `IFCUNITASSIGNMENT` declares a
`LENGTHUNIT` that resolves, and `'default'` when the scale is the unconfirmed
`1.0` (metres) assumed otherwise, for example with no `IFCPROJECT`, no
`UnitsInContext` or no `LENGTHUNIT`, or with a conversion-based unit whose chain
of units is broken, loops or is too long. An SI prefix IFC does not define, such as
`.BANANA.`, is left out and also gives `'default'`; if a conversion factor is
stated in such a unit, `lengthUnitScale` is that factor rather than `1.0`.
Prefixes and unit types are read in any case. A defaulted unit is also reported once per
parse through `onDiagnostic`, as a line starting with `units: `. A caller that
compares lengths, areas or volumes, such as an IDS check, can use it to
qualify or withhold a result. The worker transport carries the field; it is
absent on stores not parsed from STEP here.

### Borrowing compact entity columns

`CompactEntityIndex.getColumns()` exposes the four numeric backing arrays (`expressIds`, `byteOffsets`, `byteLengths`, `typeIndices`) and a copy of the `typeStrings` list. This supports column-aware consumers such as binary cache serialization without creating a reference object for every entity.

The numeric arrays are borrowed and must not be mutated. They remain valid until their owner detaches them. A transport may transfer the arrays when retiring the owning index; cache consumers must not detach them. Changing the returned string list does not change the index. Generic map-compatible indexes remain supported by the parser and cache interfaces.

### Native Rust owned index columns

`ColumnarEntityIndex::from_owned_columns(ids, starts, lengths)` consumes three
`Vec<u32>` columns. Like the borrowed `from_columns` constructor, it sorts when
needed, keeps the last input occurrence of duplicate IDs, returns an empty
index for empty columns, and returns `Err(ColumnLengthMismatch)` when the three
columns differ in length. Already sorted, unique columns retain
their existing allocations. Use `from_columns` when the caller must keep owning
its input vectors.

## Spatial Hierarchy

```typescript
import { IfcTypeEnum, type SpatialNode } from '@ifc-lite/data';

// spatialHierarchy is optional on IfcDataStore; guard before use
const hierarchy = store.spatialHierarchy;
if (!hierarchy) throw new Error('No spatial hierarchy in this model');

// Project structure
console.log(`Project: ${hierarchy.project.name}`);

// Storeys are NOT direct children of the project: the tree is
// Project -> Site -> Building -> Storey, so walk it rather than reading
// `project.children` directly.
function* storeysOf(node: SpatialNode): Generator<SpatialNode> {
  if (node.type === IfcTypeEnum.IfcBuildingStorey) yield node;
  for (const child of node.children ?? []) yield* storeysOf(child);
}

// Navigate storeys (SpatialNode.type is a numeric IfcTypeEnum)
for (const storey of storeysOf(hierarchy.project)) {
  console.log(`Storey: ${storey.name}`);

  // Get elements on this storey (byStorey is keyed by the storey express id)
  const elements = hierarchy.byStorey.get(storey.expressId) ?? [];
  console.log(`  Elements: ${elements.length}`);

  // Get storey elevation
  const elevation = hierarchy.storeyElevations.get(storey.expressId);
  console.log(`  Elevation: ${elevation}m`);
}

// Find storey for an element
const storeyId = hierarchy.elementToStorey.get(wallId);
```

The elements of a container (`SpatialNode.elements`, and `byStorey`, `byBuilding`,
`bySite` and `bySpace`) are those `IfcRelContainedInSpatialStructure` places in it,
followed by those it aggregates or nests directly and that no containment
relationship names. An element that is both contained and aggregated is
listed once, under the container that contains it. An aggregated container, such as
a building under a site, is a child node instead.

Parsed, worker-hydrated and server-loaded spatial hierarchies use the shared
`spatialLookups` helper from `@ifc-lite/data`. `getPath` accepts both a spatial
node and a contained object; containing-space queries follow live membership.

## Schema Support

IFC2X3, IFC4 and IFC4X3 are parsed with the same pipeline. `SCHEMA_REGISTRY`
is generated from IFC4; `getSchemaRegistryForVersion('IFC2X3' | 'IFC4' |
'IFC4X3')` returns the generated runtime registry for each of the three. IFC5 (IFCX) support is a separate,
beta code path (`@ifc-lite/ifcx`) not covered by the entity tables below.

Per-entity support for IFC2X3/IFC4/IFC4X3 — whether each concrete class is
in the schema registry at all, resolves to a real internal type instead of
being dropped, is routed to a geometry processor, can be created by
`@ifc-lite/create`, and converts across schema versions — is generated
directly from source, not hand-maintained, in the
[coverage ledger](../architecture/coverage-ledger.md).

### Native Rust geometry classification

`ifc_lite_core::geometry_flags_by_name(type_name)` returns
`(has_geometry, is_representationless_spatial_container)`, using the same
case normalization and legacy-type rules as the two individual predicates.
These flags classify a type; they do not establish whether a particular record
contains a usable representation.

### Schema Registry

Access runtime schema metadata (generated from `IFC4_ADD2_TC1`):

```typescript
import {
  SCHEMA_REGISTRY,
  getEntityMetadata,
  getAllAttributesForEntity,
  isKnownEntity
} from '@ifc-lite/parser';

// Check if entity type is known
if (isKnownEntity('IFCWALL')) {
  const meta = getEntityMetadata('IFCWALL');
  console.log(`Parent: ${meta.parent}`);         // 'IfcBuildingElement'
  console.log(`Abstract: ${meta.isAbstract}`);   // false

  // Get all attributes including inherited
  const attrs = getAllAttributesForEntity('IFCWALL');
  for (const attr of attrs) {
    console.log(`${attr.name}: ${attr.type}`);
  }
}
```

### Canonical names in a schema registry

`getCanonicalEntityName(registry, type)` resolves an exact EXPRESS entity name from one schema registry, case-insensitively. It returns `undefined` for an unknown name. Registries remain mutable: adding, deleting or reordering entity keys updates the next lookup, and case-colliding keys retain the first own-key match. Definitions are read from the current registry rather than cached metadata. Bundled registries are plain data. You can pass a registry directly to `structuredClone` or `postMessage`. A copy has independent definitions and lookups.

```ts
import { getCanonicalEntityName, getSchemaRegistryForVersion } from '@ifc-lite/parser';
const registry = getSchemaRegistryForVersion('IFC4X3');
const entityName = getCanonicalEntityName(registry, 'IFCRAILWAY');
```

For a finite synchronous operation that resolves many records, `createSchemaEntityNameSnapshot(registry)` captures ordered entity keys once. Pass the snapshot as the optional final argument to `getCanonicalEntityName`, `getAttributeNamesForSchema`, or `resolveEffectiveEntityRecord`. Metadata definitions remain live; keys added or reordered after capture are observed by a fresh snapshot or a normal public lookup. A snapshot from another registry is ignored. Native Group operations create a fresh snapshot for each graph; they do not freeze the public registry.

```ts
import { createSchemaEntityNameSnapshot, getAttributeNamesForSchema, getSchemaRegistryForVersion } from '@ifc-lite/parser';
const registry = getSchemaRegistryForVersion('IFC4X3');
const names = createSchemaEntityNameSnapshot(registry);
const attributes = getAttributeNamesForSchema('IFCRAILWAY', 'IFC4X3', names);
```

## Advanced Extractors

### Materials

```typescript
import { extractMaterialsOnDemand } from '@ifc-lite/parser';

const material = extractMaterialsOnDemand(store, wallId);
if (material) {
  console.log(`Material (${material.type}): ${material.name ?? '(unnamed)'}`);

  // Layered materials carry resolved layer entries (thickness is in metres)
  for (const layer of material.layers ?? []) {
    console.log(`  Layer: ${layer.materialName ?? '(unnamed)'} (${layer.thickness})`);
  }
}
```

Use `extractAllMaterialsOnDemand(store, wallId, view?)` when an element may carry
more than one material association.

### Georeferencing

```typescript
import {
  extractGeoreferencingOnDemand,
  transformToWorld
} from '@ifc-lite/parser';

const georef = extractGeoreferencingOnDemand(store);

if (georef?.hasGeoreference) {
  console.log(`CRS: ${georef.projectedCRS?.name}`);
  console.log(`Eastings: ${georef.mapConversion?.eastings}`);
  console.log(`Northings: ${georef.mapConversion?.northings}`);

  // Transform a local coordinate (tuple) to world; returns a tuple or null
  const world = transformToWorld([10, 20, 0], georef);
  if (world) {
    console.log(`World: ${world[0]}, ${world[1]}, ${world[2]}`);
  }
}
```

Stores reconstructed without STEP resource rows can supply immutable
`IfcDataStore.georeferencing` (`GeoreferenceInfo` or `null`) alongside
`lengthUnitScale`. `extractGeoreferencingOnDemand` uses this pre-extracted
fact before scanning STEP bytes. An absent field retains ordinary source
extraction; `null` explicitly records that no georeference was supplied. The
worker transport preserves these fields when reconstructing a store.

`computeTransformMatrix(MapConversion)` derives the canonical 4×4 matrix
from the current conversion, including its optional axis scale factors.

`mapAxisPair(xAxisAbscissa, xAxisOrdinate)` returns the direction a map
conversion states as `[abscissa, ordinate]`. The two attributes are a direction
only together: with one missing it returns `[1, 0]`, no rotation, the same
reading `computeTransformMatrix` uses.

### Classifications

```typescript
import {
  extractClassificationsOnDemand,
  buildClassificationUsageTree
} from '@ifc-lite/parser';

// Get classifications for one element (including inherited type classifications)
const codes = extractClassificationsOnDemand(store, wallId);
for (const code of codes) {
  console.log(`${code.identification} - ${code.name}`);
  // e.g., "Pr_60_10_32 - External walls"; code.path walks up the reference chain
}

// Group elements by classification across the model
const tree = buildClassificationUsageTree(store);
for (const system of tree) {
  console.log(`${system.Name ?? system.kind}: ${system.children.length} references`);
}
```

The classification readers accept an optional native mutation view: `extractClassificationsOnDemand(store, entityId, mutationView)` and `extractClassificationSystemsOnDemand(store, mutationView)`. Definitions, references and association/type memberships then use the effective IFC records, with the same named/positional attribute precedence as export. Model-local caches refresh at the overlay revision. Source-empty stores retain unresolved markers for source attributes they cannot reconstruct; complete authored records remain readable. Source association endpoint edits require the original source bytes: forwarded immutable memberships cannot reconstruct those live edits, so callers must refuse population claims for that case. An unresolved classification chain does not establish that an explicitly named system is absent.

`buildClassificationUsageTree(store, mutationView)` answers the reverse question for a whole model: which classifications are used, how their references nest through `ReferencedSource`, and which elements carry each one. Classifications with the same `Name` form one node whose `editions` list every distinct `Source` and `Edition`; references merge only when classification, code and name agree. By default a reference on a type is listed under the type's occurrences. Pass `buildClassificationUsageTree(store, mutationView, 'direct')` to keep each reference on its assigned entity, including types. Direct mode also includes unassigned systems declared in the STEP file. To browse direct assignments to elements only, intersect each node's `elementIds` with the model's `IfcElement` occurrences. `no-system` holds references that end without an `IfcClassification`, and `unresolved` holds broken chains and IFC2X3 `IfcClassificationNotation` targets. The result is memoised per store until an edit can change it, so an unrelated property edit returns the same tree; it must not be modified.

### Results of `IfcParser.parse()`

New code should use the on-demand readers above. For a legacy `ParseResult` from `IfcParser.parse()`, the eager parser stores uppercase STEP names. In 20.1.0, `extractMaterials`, `extractClassifications`, and `extractGeoreferencing` return empty results on those uppercase names, so prepare PascalCase entity names and type-index keys first. From the next release, all three batch extractors read uppercase STEP names directly without remapping:

```typescript
import {
  extractClassifications,
  extractGeoreferencing,
  extractMaterials,
  getClassificationPath,
  getClassificationsForElement,
  getMaterialForElement,
  getMaterialNameForElement,
  groupElementsByClassification,
  normalizeIfcTypeName,
  transformToWorld,
  type IfcEntity,
} from '@ifc-lite/parser';

const entities = new Map<number, IfcEntity>();
const entitiesByType = new Map<string, number[]>();
for (const [id, entity] of parseResult.entities) {
  const type = normalizeIfcTypeName(entity.type);
  entities.set(id, { ...entity, type });
  const ids = entitiesByType.get(type) ?? [];
  ids.push(id);
  entitiesByType.set(type, ids);
}

const materials = extractMaterials(entities, entitiesByType);
const materialName = getMaterialNameForElement(wallId, materials);
const materialId = getMaterialForElement(wallId, materials);
if (materialId !== undefined) {
  console.log(`Material: ${materialName ?? materials.materials.get(materialId)?.name}`);
  const layerSet = materials.materialLayerSets.get(materialId);
  if (layerSet) {
    for (const layerId of layerSet.layers) {
      const layer = materials.materialLayers.get(layerId);
      if (!layer) continue;
      const layerMat = materials.materials.get(layer.material);
      // layer.thickness is in the file's length unit (extractMaterialsOnDemand converts to metres)
      console.log(`  Layer: ${layerMat?.name ?? layer.material} (${layer.thickness})`);
    }
  }
}

// Always returns an object; hasGeoreference says whether the model declares one.
const georef = extractGeoreferencing(entities, entitiesByType);
if (georef.hasGeoreference) {
  console.log(georef.projectedCRS?.name, georef.mapConversion?.eastings, georef.mapConversion?.northings);
  const world = transformToWorld([10, 20, 0], georef);
  if (world) console.log(world);
}

const classifications = extractClassifications(entities, entitiesByType);
for (const code of getClassificationsForElement(wallId, classifications)) {
  const path = getClassificationPath(code.id, classifications);
  console.log(`${code.identification} - ${code.name}`, path);
}
for (const [code, elementIds] of groupElementsByClassification(classifications)) {
  console.log(`${code}: ${elementIds.length} elements`);
}
```

### Volume by material member

Use `extractMaterialVolumes(store, entityId, view?)` to get an element's volume in
cubic metres and a share for each material member. It tries `NetVolume`, then
`GrossVolume` on the occurrence before checking the type. Missing or unconvertible volumes return `null`. A refused unit can still be followed by a usable value. Check `volumeSource` and `complete`. Measured zero stays zero.

Each association splits the **same** element volume. Choose the association
you need before summing its shares. Repeated materials keep their original
positions. Layer thicknesses and constituent widths are in metres.
If every constituent has a `Fraction` and the sum is below one, each keeps
its declared share and the remainder stays unallocated. Totals above one
are normalized to one. A `Fraction` outside `[0, 1]` (or otherwise invalid when
present) is ignored by the panel and makes volumes incomplete (`unresolved: true`,
`complete: false`). Constituents with no `Fraction` share the remainder
by matching `IfcPhysicalComplexQuantity` groups with `Discrimination` `'Layer'`,
a unique constituent name within the definition (or `IfcMaterial.Name` when unnamed),
and a single `'Width'` or `'Thickness'` `IfcQuantityLength` child; duplicate
constituent names in the same definition, distinct duplicate `'Layer'` groups, or
multiple matching width children do not attach a width. If the occurrence declares any matching width
for a name, including an unusable one (missing value, negative value, duplicate
width, or unresolved explicit unit), it stays on the occurrence. The type
supplies only the names the occurrence lacks. Without widths for every such
member, they split equally. Width and volume inheritance are independent.
Widths from a quantity set the journal deletes, or from a duplicate set the
type merge rejects, do not count.
Profiles and lists split equally. For `IfcMaterialProfileSetUsageTapering`,
the reader reads both `ForProfileSet` and `ForProfileEndSet` and marks the
association `unresolved` (`complete: false`) because endpoint profile sets
do not define volume proportions along the taper.
A single material receives the whole volume.

Check both `complete` and `elementVolume !== null` before using the result
for totals. `complete` covers both read failures and material splits. An element with no
volume quantity can still be complete. For a [net total](developer-workflows.md#what-the-total-covers), require `volumeSource === 'NetVolume'` as well. A measured zero counts.

An association is `unresolved` if it lacks or skips member records, if a
usage names something other than a set, if any constituent has a present
invalid `Fraction`, if all fractions are explicit
and sum to less than one, or if explicit fractions leave nothing for members
with no fraction. A layer set with any unusable thickness is unresolved.
If none are usable, its layers receive equal shares.

`complete` is also false while relationships are still loading or when the
view attaches or detaches an occurrence quantity set. The reader reports
the same gap for a refused type read, a complex width read over its limit,
an edited quantity whose unit cannot be converted, an unresolved explicit
unit on a volume candidate, or an unusable required constituent width.

A material-only view may combine edited materials with source quantities,
so `complete` is false. Server-parsed stores without source bytes provide
raw quantity values without the unit references needed to convert them.
Their volumes are `null` and `complete` is false.

### Material occurrence precedence

`extractAllMaterialsOnDemand(store, entityId, view)` returns every occurrence assignment, falling back to the entity's type only when the occurrence has none. The optional native mutation view applies current relationship retargeting, deletions, aliases, material edits and newly authored assignment shapes through the same effective readers used for STEP export.

`extractMaterialPropertiesOnDemand(store, entityId, view, revision)` uses the same current assignments for generic material property groups. The newest edit wins across named and positional spellings for the same slot, matching exported records. An unset layer `IsVentilated` remains undefined rather than becoming an explicit false value.

Measure can use a common density across all materials without knowing their proportions. Different densities require a complete set of volume fractions or layer thicknesses. An explicitly declared density unit must identify mass per volume.

`materialAssignmentsAvailable(store, entityId, view)` reports whether the supplied graph and current edits can prove the complete selected material membership. Source-empty transport without membership data, or with relevant edits to unavailable source relationship records, yields `false`; retained source markers and authored records do not establish a complete count. The Assistant reports null totals and unverified source markers in those cases.

### Other on-demand readers

`@ifc-lite/parser` exports more store readers than this page walks through.
Most read one entity from an `IfcDataStore`. The table lists the common ones;
`packages/parser/src/index.ts` has the full export list:

| Function | Returns |
|---|---|
| `extractMaterialsOnDemand(store, entityId, view?)` | The entity's first resolved material (`MaterialInfo`), or `null` |
| `extractAllMaterialsOnDemand(store, entityId, view?)` | Every material associated with the entity (`MaterialInfo[]`) |
| `extractMaterialPropertiesOnDemand(store, entityId, view?)` | Property sets of the entity's materials, one group per material (`MaterialPsetGroup[]`) |
| `buildMaterialUsageIndex(store)` | For each base `IfcMaterial`, the elements that use it (`Map<number, MaterialUsage>`) |
| `extractExactRelatedIds(store, entityId, relationshipType, direction)` | The ids related through one relationship type, in either direction (`number[]`) |
| `extractGroupAssignmentFactorOnDemand(store, groupId, memberId)` | The `Factor` of an `IfcRelAssignsToGroupByFactor` assignment, or `undefined` |
| `extractGeoreferencingOnDemand(store)` | The model's georeferencing (`GeoreferenceInfo`), or `null` |
| `extractRelationshipsOnDemand(store, entityId)` | The entity's relationships (`EntityRelationships`) |
| `extractDocumentsOnDemand(store, entityId, view?)` | Associated documents (`DocumentInfo[]`) |
| `extractGroupMembersOnDemand(store, groupId)` | The members of a group (`GroupMember[]`) |
| `extractTypeEntityOwnProperties(store, typeEntityId, view?)` | A type's own property sets, the property counterpart of `extractTypeEntityOwnQuantities` |
| `mergeInheritedQuantitySets(ownSets, inheritedSets)` | Occurrence quantity sets merged over inherited ones, the quantity counterpart of `mergeInheritedPropertySets` |
| `extractProjectUnits(source, entityIndex, projectId?)` | The project's unit assignment, read from source bytes without a full store |
| `resolveLengthUnit(source, entityIndex, projectId?, onDiagnostic?, onWarning?)` | The project's length unit as geometry reads it (`ResolvedLengthUnit`): `scale` in metres, `source`, and `unusableFactor: true` when a conversion factor in its chain is unusable or the chain cannot be followed to metres, so that no geometry can be built. Optional `onWarning` receives the once-per-index warning in place of the console, so a partial reader can defer it until the unit chain is complete. |
| `declaredPlaneAngleToRadians(source, entityIndex, projectId, onDiagnostic?)` | The size of the project's angle unit in radians as geometry reads it, or `undefined` when it declares none that can be used, where the radian applies |
| `extractCostOnDemand(store, options?)` | The 5D cost graph (`CostGraphExtraction`) |

## Current inherited type quantities

`extractTypeQuantitiesOnDemand(store, expressId)` reads the parsed source snapshot.
Pass a native mutation view as the optional third argument to follow current
`IfcRelDefinesByType` assignments and native type quantity attribute edits.
The shared collector retains its existing quantity type, unit and numeric rules.
Consumers still append type quantities after occurrence quantities so their own
declared bases take precedence. Extraction does not write, export, or recompute
geometry. Source-free stores retain the
existing prebuilt quantity-table path in their consumers.

```typescript
import { extractTypeQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';

function currentTypeQuantities(store: IfcDataStore, expressId: number, view: MutablePropertyView) {
  return extractTypeQuantitiesOnDemand(store, expressId, view)?.quantities ?? null;
}
```

For current reads that need completeness, `readCurrentTypeQuantities(store,
expressId, view)` returns `{ status, reason, value }`. Unavailable coverage means
current inherited facts remain unknown, with an explicit reason. Keep occurrence
quantities separate and preserve that coverage instead of displaying a verified
empty type inventory or retrying the source snapshot. The current reader bounds
relationship references, type definitions and quantity members; unsupported
quantity classes or unreadable values also produce unavailable coverage. Explicit
quantity units use the same canonical resolver with current native records,
including newly allocated unit entities. Unreadable/deleted/unsupported units,
cycles, or more than 512 unit dependency reads refuse current coverage instead
of falling back to an obsolete scale or default SI. That concerns the units of
the records. A unit that an edit of the type's own quantity names is read as STEP
export writes it: the file's unit of that kind and size, or a standard unit. If
the export cannot write it, only that quantity has `explicitUnitUnresolved`: its
value is shown, but must not be used in a calculation. Source-only reads retain
their existing unit conventions.

```typescript
import { readCurrentTypeQuantities, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';

function verifiedCurrentTypeQuantities(store: IfcDataStore, expressId: number, view: MutablePropertyView) {
  const result = readCurrentTypeQuantities(store, expressId, view);
  return { status: result.status, reason: result.reason, quantities: result.value?.quantities ?? null };
}
```

When a quantity's `Unit` is unset, its raw value uses the current project's
`UnitsInContext`. `readCurrentProjectUnits(store, view?, projectId?)` follows the
current project, unit assignment and canonical unit dependencies. Omit the view
to validate units from the saved IFC. A saved unset `UnitsInContext` uses SI
defaults, while an explicit clear in the live view makes the context unavailable.
The optional project id selects an owning project. Omission keeps the canonical
default-project convention. Available results hold a `ProjectUnits` resolver. Unreadable, deleted,
unsupported, cyclic or oversized contexts yield `value: null` and an explicit
unavailable reason. Preserve that coverage instead of substituting the source
snapshot or interpreting a raw occurrence quantity as SI. These current reads
bound the project inventory and allow at most 512 dependency reads. They do not
change source-only conventions, annotate implicit quantities as explicit units,
or reinterpret cached geometry.

Unavailable project context leaves implicit property and quantity values raw, without
a physical suffix or display-unit conversion. Dimensionless rows remain readable.
A quantity with an independently resolved explicit native Unit retains its own
symbol and canonical SI scale, including display overrides. Current view records
are consulted even when the store has no source buffer.

For occurrence quantities, pass the native mutation view as the optional third
argument to `extractQuantitiesOnDemand(store, expressId, view)`. It reads current
member `Unit` dependencies, including edits, replacement, deletion and Undo.
An unresolved explicit unit leaves the value raw instead of substituting SI.
Current inventory reads are bounded to 256 sets, 4,096 members and 512 unit
dependency reads. Oversized unit records are also refused. If a bound is exceeded
or a set's member list is unreadable, the reader throws
`OccurrenceQuantityReadError`; consumers should report unavailable coverage
instead of displaying an empty result as verified absence. Synchronous SDK and
export callers may propagate this typed error and fail the operation explicitly;
consumers with per-element coverage contracts must report unavailable rows.
Source-only two-argument
reads retain their existing behavior.

```typescript
import { readCurrentProjectUnits, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';

function currentVolumeContext(store: IfcDataStore, view: MutablePropertyView) {
  const current = readCurrentProjectUnits(store, view);
  return { status: current.status, reason: current.reason,
    volumeUnit: current.value?.resolvedForUnitType('VOLUMEUNIT') ?? null };
}
```

### Source quantity sets owned by a type

`extractTypeEntityOwnQuantities(store, typeExpressId)` reads a type object's source quantity sets directly, including `HasPropertySets`, with the same canonical quantity collection and definition-identity rules as `extractTypeQuantitiesOnDemand(store, occurrenceExpressId)`. It returns an empty array when the source type has no supported numeric quantities. Opaque physical quantity members remain in the native IFC graph; this numeric projection does not describe them. The reader leaves the source bytes unchanged.

```typescript
import { extractTypeEntityOwnQuantities } from '@ifc-lite/parser';

const typeExpressId = 42; // The selected type object's model-local express ID.
const typeQuantitySets = extractTypeEntityOwnQuantities(store, typeExpressId);
```

The optional third argument to `extractTypeEntityOwnQuantities` is a native
metadata view. It reads that type's current `HasPropertySets`, quantity atoms and
explicit unit dependencies, including a pending type. This writer base shares
canonical quantity decoding and unit resolution. Unreadable or unsupported
current dependencies throw instead of returning a verified empty base. Current
reads allow at most 256 definitions, 4,096 quantity references, 8,192 entity reads
and 512 unit dependency reads. The two-argument source reader is unchanged.

The optional current native view of `extractTypeEntityOwnQuantities` also reports `explicitUnitType` for resolved explicit quantity units. The type-owned writer uses this canonical IFC unit category to refuse a dimension-changing edit that would retain an incompatible native unit; the two-argument source-only output is unchanged.

Current occurrence-facing type quantity reads also project canonical quantity-journal
claims when the view exposes them and the export's mutation history nominates that
type/set. A default-history type write is visible in the live reader and the
Properties volume breakdown before export, with native definition identity and
explicit-unit metadata retained. A tracked write followed by a `skipHistory`
write reads the current overlay value. A standalone `skipHistory: true` quantity
write with no history nomination retains the existing native export/read basis;
this repair does not change that separate export-nomination contract. Source-only
reads without a view remain unchanged. Unsupported unit intent, incompatible
retained dimensions, or ambiguous definition identities report unavailable
coverage rather than presenting a fabricated physical quantity.

The Properties quantities tab currently lists occurrence-owned sets. Independently
inherited Length sets are not added to that list by this writer repair; the
canonical quantity reader and `QuantitySetCard` still preserve their physical
unit metadata. The existing zone breakdown displays inherited volume bases.

The Type quantity journal projection preserves native quantity-set order when
replacing an existing GUID-owned set, so the live volume basis and saved model
use the same first matching quantity. New definitions follow existing sets.

`findSourceProjectLengthUnit` finds a length unit of the project by its name in
the file as it was read, without the session's edits. To find the unit an edit
names, use `unitChoices`, which reads the project and its units as the session
has them. `normalizeMapUnitName` spells a name the way both compare it.
The source resolver uses the first effective source `IfcProject`, its source
`UnitsInContext`, and source assigned length units. Deleted units, unassigned
units, overlay-created units, and unsupported labels cannot supply a source
replacement reference. Labels compare whole canonical unit names rather than
substrings; the physical scale is retained.

Pass current effective `IfcProject` ids as `projectIds`, excluding deleted or
retyped projects with the canonical `iterateEffectiveEntities` inventory. The
`isDeleted` callback filters assignment and unit references; it does not filter
the project inventory supplied by the caller.

Declared quantity units take precedence over project units. The canonical
`quantitySiScale` uses a resolved member `Unit` before the project assignment.
If an explicit native unit is present but cannot be resolved, the collected
quantity retains `explicitUnitUnresolved: true`; its scale is unavailable
(`NaN`), rather than silently inheriting a project scale. Consumers must not
publish that raw value as a physical SI measurement.

The same holds for the project's own unit. `ProjectUnits` tells two cases
apart: a kind the file leaves out (`isOmitted`) may be taken as SI, or as the
square and cube of the length unit, while a kind it declares in a way that
cannot be read (`isUnreadable`) has no scale. `projectUnitSiScale` and
`quantitySiScale` then answer `NaN`. To compare two files, `scaledPropertyValue`
and `scaledQuantityValue` answer such a number as text together with how the
file writes the unit, so that it equals neither the same number in metres nor
one in another unknown unit.

Structural reads via `extractStructuralOnDemand` preserve IFC2X3 action
references (`CausedBy`, `VaryingAppliedLoadLocation`, ordered
`SubsequentAppliedLoads`) and varying surface-member values
(`SubsequentThickness`, `VaryingThicknessLocation`). The analysis model exposes
`OrientationOf2DPlane` and IFC4+ `SharedPlacement`. These reference fields use
model-local express ids; attributes the schema does not declare are
`undefined`. Repeated subsequent-load references remain repeated, in station
order.

## Error Handling

```typescript
import { parseModel, IfcInputError } from '@ifc-lite/parser';

try {
  const { store, report } = await parseModel(buffer);
  if (report.completeness !== 'complete') {
    throw new Error(`Incomplete record scan: ${report.completeness}`);
  }
  console.log(`Parsed ${store.entityCount} entities`);
} catch (error) {
  // parseModel() throws IfcInputError for empty input, a bad IFCZIP archive,
  // a file with no STEP header, a truncated file (no END-ISO-10303-21;), no
  // DATA section, or a DATA section whose content holds no readable record.
  // Records inside a valid envelope are still parsed tolerantly; read the
  // returned scan report to judge coverage.
  //
  // Lower-level parseColumnar() skips envelope validation (an unresolved schema
  // falls back to IFC4, and malformed records are reported via onDiagnostic /
  // onScanReport rather than thrown).
  if (error instanceof IfcInputError) {
    console.error(`Invalid input (${error.code}): ${error.message}`);
  } else if (error instanceof Error) {
    console.error(`Parse failed: ${error.message}`);
  } else {
    throw error;
  }
}
```

## Performance Comparison

| Mode | Use Case |
|------|----------|
| `parseModel()` | Default: checked columnar parse with a scan report |
| `parseColumnar()` | Deliberate recovery of damaged files |
| `GeometryProcessor.processAdaptive()` | Geometry: one batch for small files, streamed batches for large ones |
| Server | Production, caching |

For measured numbers, see the [Performance guide](performance.md).

### Performance Tips

1. **Use `parseModel()`** - checked columnar parsing (reserve `parseColumnar()` for damaged-file recovery)
2. **Use on-demand properties** - Don't pre-load all properties
3. **Use workers** - Import `WorkerParser` from `@ifc-lite/parser/browser` for non-blocking parsing
4. **Use server for large files** - Parallel processing and caching

## Multi-Model Loading

When working with multiple IFC files (e.g., architectural, structural, and MEP models), use the federation system to load and coordinate them with unified selection and visibility. Each model receives an ID offset to prevent express ID collisions across files. See the [Federation Guide](federation.md) for details on multi-model loading, global ID resolution, and coordinated visibility control.

## Next Steps

- [Server Guide](server.md) - Server-based parsing with caching
- [Geometry Guide](geometry.md) - Process geometry
- [Query Guide](querying.md) - Query parsed data
- [Federation Guide](federation.md) - Load and coordinate multiple models
- [API Reference](../api/typescript.md) - Complete API docs
