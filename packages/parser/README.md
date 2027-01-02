# @ifc-lite/parser

Columnar IFC parser for your own viewer or pipeline. Tokenizes STEP files, builds columnar TypedArray storage, and ships full type-safe coverage of all 776 IFC4 entities. Use `parseModel` for STEP or IFCZIP and check `report.completeness`. This checks the record scan, not schema validity or geometry. IFC2X3, IFC4, and IFC4X3 files are detected and parsed at runtime; mixed STEP and IFC5 (IFCX) inputs are handled via `parseAuto`.

## Installation

```bash
npm install @ifc-lite/parser
```

## Which package for reading and querying?

| Package | Entry point | Job |
|---|---|---|
| [`@ifc-lite/sdk`](https://www.npmjs.com/package/@ifc-lite/sdk) | `openModel` (`@ifc-lite/sdk/headless`) + `bim.query()` | Open a file in a script, read values, change it, check or export in one session |
| [`@ifc-lite/parser`](https://www.npmjs.com/package/@ifc-lite/parser) | `parseModel` | Open STEP or IFCZIP in your own pipeline. Check `report.completeness` before using the store. |
| [`@ifc-lite/query`](https://www.npmjs.com/package/@ifc-lite/query) | `new IfcQuery(store)` | Run fluent or browser SQL queries when you already have an `IfcDataStore` |
| [`@ifc-lite/ifcx`](https://www.npmjs.com/package/@ifc-lite/ifcx) | `parseIfcx` for one file, `parseFederatedIfcx` for several | Read one IFCX file or compose an ordered layer stack. |

## Parse a file

```typescript
import { parseModel } from '@ifc-lite/parser';

const response = await fetch('model.ifc');
if (!response.ok) throw new Error(response.statusText);
const buffer = await response.arrayBuffer();

const started = performance.now();
const { store, report } = await parseModel(buffer, {
  onProgress: ({ phase, percent }) => console.log(`${phase}: ${percent.toFixed(1)}%`),
});
if (report.completeness !== 'complete') {
  throw new Error(`Incomplete record scan: ${report.completeness}`);
}

// store.entities    - typed access by expressId
// STEP property and quantity tables are empty. Use store.getProperties(id) and store.getQuantities(id) on demand.
// store.spatialHierarchy.byStorey  - Map<storeyId, elementIds[]>
console.log(`${store.entityCount} entities, schema ${store.schemaVersion} (${(performance.now() - started).toFixed(0)} ms)`);
```

`parseModel` validates STEP or IFCZIP input and uses `parseColumnar`'s scan selection and TypedArray storage. It reads properties, quantities, materials, classifications, documents and attributes on demand.

`extractDocumentsOnDemand(store, expressId, mutationView?)` folds current native
document and association edits with the same positional precedence as STEP export.
Existing normalized document fields keep their casing. Optional target identity and
`unresolved`/`sourceOrigin` distinguish unreadable metadata and immutable forwarded
associations when source bytes are absent; such rows do not prove current membership.

### Other ways

- **Best-effort recovery:** For recovery, import `IfcParser` from `@ifc-lite/parser` and call `new IfcParser().parseColumnar(buffer)`. It skips `parseModel`'s input checks and may return partial data.
- **Keep a browser page responsive:** `WorkerParser` from `@ifc-lite/parser/browser` runs `parseColumnar()` in a Web Worker.
- **Mixed STEP and IFCX inputs:** `parseAuto(buffer)` returns `{ format, data }`. STEP `data` is an `IfcDataStore`. IFCX `data` is an `IfcxParseResult` and the result also exposes `meshes`. For direct IFCX parsing or layer composition use [`@ifc-lite/ifcx`](https://www.npmjs.com/package/@ifc-lite/ifcx).

```typescript
import { parseAuto } from '@ifc-lite/parser';

const result = await parseAuto(buffer);
// result.format is 'ifc' (data: IfcDataStore) or 'ifcx' (data: IfcxParseResult, meshes)
```

### Project length units

For STEP files, `store.lengthUnitScale` converts project lengths to metres.
An `IfcConversionBasedUnitWithOffset` with a zero `ConversionOffset` uses
the same conversion as an `IfcConversionBasedUnit`, including when another
unit refers to it. A one-yard edge measures 0.9144 metres.

A nonzero or unreadable length offset, or an `IfcContextDependentUnit` used
for length, leaves the scale unconfirmed. So does a conversion-based length unit
whose chain of units cannot be followed to metres: a unit it is given in is
missing or cannot be read as a length, the chain loops, or it names more than eight further
conversion-based units. The parser reports a unit diagnostic
and sets `store.lengthUnitSource` to `'default'`. Geometry processing refuses
to generate meshes for those declarations.

## Type-safe entity access

All 776 IFC4 entities ship as TypeScript types via the generated schema.

```typescript
import type { IfcWall, IfcDoor, IfcSlab } from '@ifc-lite/parser';
import { isKnownEntity, getEntityMetadata } from '@ifc-lite/parser';

// Schema metadata
const meta = getEntityMetadata('IfcWall');
if (meta) {
  console.log(meta.parent);              // 'IfcBuildingElement'
  console.log(meta.inheritanceChain);    // ['IfcRoot', ..., 'IfcWall']
  console.log(meta.allAttributes);       // every attribute including inherited
}

// Schema membership check
console.log(isKnownEntity('IfcWall'));     // true
console.log(isKnownEntity('IfcWidget'));   // false
```

## On-demand property extraction

Properties and quantities are extracted lazily — pay only for what you read.

```typescript
import {
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  extractMaterialsOnDemand,
  extractClassificationsOnDemand,
} from '@ifc-lite/parser';

const wallId = 12345;

const psets = extractPropertiesOnDemand(store, wallId);
//   [{ name: 'Pset_WallCommon', properties: [{ name: 'FireRating', value: 'REI 60' }, ...] }]

const qsets = extractQuantitiesOnDemand(store, wallId);
// Pass a native mutation view to resolve current occurrence member Units and dependencies.
// const currentQsets = extractQuantitiesOnDemand(store, wallId, mutationView);
//   [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'Length', value: 5.0 }, ...] }]

const material = extractMaterialsOnDemand(store, wallId);
//   { name: 'Concrete C30/37', layers: [{ name: 'Concrete', thickness: 0.15 }, ...] }

const classifications = extractClassificationsOnDemand(store, wallId);
// Pass a native mutation view to read current classification edits before export.
// const currentClassifications = extractClassificationsOnDemand(store, wallId, mutationView);
//   [{ system: 'Uniclass 2015', identification: 'Pr_60_10_32', name: 'External walls', ... }]
```

Current occurrence quantity reads with a native mutation view throw
`OccurrenceQuantityReadError` when their complete inventory cannot be read within
the 256-set / 4,096-member / 512-unit-read bounds, a unit record is oversized,
or a member list is unreadable. Report this as
unavailable coverage instead of treating it as an empty inventory. Source-only
two-argument reads retain their existing behavior.

## Georeferencing

```typescript
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';

const georef = extractGeoreferencingOnDemand(store);

if (georef?.hasGeoreference) {
  console.log(`CRS: ${georef.projectedCRS?.name}`);
  console.log(`Origin: ${georef.mapConversion?.eastings}, ${georef.mapConversion?.northings}, ${georef.mapConversion?.orthogonalHeight}`);
  console.log(`Grid north: ${georef.mapConversion?.xAxisAbscissa}, ${georef.mapConversion?.xAxisOrdinate}`);
}
```

In a file with several projects, the georeference can belong to a later project in another length unit than the
file's (the first project's). Read the map conversion with `georeferenceLengthUnitScale(georef, store.lengthUnitScale ?? 1)`:
it returns that project's unit (`georef.projectLengthUnitScale`) when there is one, else the file's. When the units of
that project cannot be read, `projectLengthUnitScale` is `null` and only the CRS is returned.

The exported, immutable `SI_PREFIX_MULTIPLIERS` table maps the exact `IfcSIPrefix`
enumeration names to their numeric prefix factors. IFC readers and STEP compatibility writers
share this table; an unknown prefix must be refused rather than treated as 1.

## Read cost data

```typescript
import { evaluateCostItem, extractCostOnDemand } from '@ifc-lite/parser';

const cost = extractCostOnDemand(store);
const result = evaluateCostItem(cost, cost.CostItems[0].expressId);
console.log(result.Amount, result.Currency, result.Diagnostics);
```

The read model preserves ordered `CostValues`, direct `CostQuantities`, shared
references, and the original `IfcRelNests`/assignment relationship endpoints.
Rates use only `IfcCostItem.CostQuantities`; product Qto values are never used as
an implicit fallback. Direct quantities make the item's values unit costs even
when `UnitBasis` is absent. IFC4 and IFC4X3 support exact-decimal arithmetic
(`ADD`, `SUBTRACT`, `MULTIPLY`, `DIVIDE`, plus `MODULO` in IFC4X3 only),
currencies, compatible `UnitBasis` conversion, and named or `*` nested-category
totals. The [IFC4X3_ADD2 informal proposition for IfcAppliedValue](https://standards.buildingsmart.org/IFC/RELEASE/IFC4_3/HTML/lexical/IfcAppliedValue.htm)
requires two positive integer operands for `MODULO`. As a parser extension,
a single operand passes through unchanged, longer lists fold left to right,
and decimal or negative operands use truncated remainder with the dividend’s
sign. Evaluation requires compatible units and currencies and diagnoses zero
divisors (`DIVISION_BY_ZERO`) and sub-exponent underflow (`INVALID_NUMBER`).
In IFC4, the parser withholds the result of `MODULO` and reports
`UNSUPPORTED_APPLIED_VALUE`. Invalid quantities or incompatible dimensions produce diagnostics and
withhold the total instead of returning a partial result. IFC2X3 cost metadata and legacy
relationships remain inspectable, with an explicit partial-read diagnostic;
IFC2X3 evaluation is intentionally unsupported.

## Metadata and structural extraction

`effectiveMetadataRecord(store, expressId, mutationView?)` is the shared native
metadata read primitive used by classification, document and viewer structural
consumers. It returns the current EXPRESS class/attributes, applies native edit
markers and named/positional precedence, and invalidates cached source fields
when the model's source transport changes. It never reads retained source-byte
closures when the current store has no source bytes.

Structural extraction retains its existing `StructuralExtractionView.readEntity`
callback. Applied loads and supports now use that same current record callback;
the native configuration walk keeps its depth, path-cycle and work bounds and
reports dropped slots and truncation. Existing normalized structural DTO casing
is unchanged. IFC2X3-only divergences remain the native reader's documented
best-effort boundary.

`extractStructuralOnDemand(store, view?)` also exposes model-local EXPRESS
references as `analysisModels[].OrientationOf2DPlane` and `SharedPlacement`,
`activities[].CausedBy` and `VaryingAppliedLoadLocation`, and
`members[].VaryingThicknessLocation`. IFC2X3 varying actions retain ordered
load reference ids in `SubsequentAppliedLoads`; varying surface members retain
numeric stations in `SubsequentThickness`. Attributes absent from the file's
schema are `undefined`. Resolve these ids within the same model; load-reference
arrays preserve station order and repeated references.

## Subpath exports

- `@ifc-lite/parser/browser` exports `WorkerParser`, which runs `parseColumnar()`
  in a Web Worker on a `SharedArrayBuffer` of the IFC bytes, plus the spare-worker
  helpers `prepareSpareParser`, `hasSpareParserWorker`, `isSpareParserWorkerWarming`
  and `releaseSpareParserWorker`. It uses bundler worker imports, so it is browser-only.
- `@ifc-lite/parser/structural-glyphs` exports `structuralGlyphs(store, extraction)`,
  which turns the supports and loads of an `extractStructuralOnDemand()` result into a
  plain-data glyph list. Every glyph carries a kind, position and source entity.
  Supports, forces and moments carry a direction, displacements may carry one,
  and forces and moments also carry a magnitude.

## Performance

Storage is TypedArray-backed and columnar, and properties are extracted on
demand. Measured load times (stamped from the committed benchmark baseline)
and the separately measured WASM bundle size live in the
[Performance guide](https://ifclite.dev/docs/guide/performance/).

## API

See the [Parsing Guide](https://ifclite.dev/docs/guide/parsing/) and [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-liteparser).

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
