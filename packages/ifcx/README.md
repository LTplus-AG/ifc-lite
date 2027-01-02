# @ifc-lite/ifcx

IFC5 (IFCX) parser for IFClite. Parses the JSON-based IFCX format with ECS composition, USD geometry, and federated layer support — and writes IFCX too. Convert STEP with `ifc-lite convert model.ifc --schema IFC5 --out model.ifcx`. To read either format use `parseAuto` from [`@ifc-lite/parser`](https://www.npmjs.com/package/@ifc-lite/parser). Compatible with the existing IFClite data pipeline so you can mix IFC4 STEP and IFC5 IFCX in the same scene.

## Installation

```bash
npm install @ifc-lite/ifcx
```

## Parse an IFCX file

```typescript
import { parseIfcx } from '@ifc-lite/ifcx';

const response = await fetch('model.ifcx');
if (!response.ok) throw new Error(response.statusText);
const buffer = await response.arrayBuffer();

const result = await parseIfcx(buffer, {
  onProgress: ({ phase, percent }) => console.log(`${phase}: ${percent}%`),
});

console.log(`${result.entityCount} entities, ${result.meshes.length} pre-tessellated meshes`);
console.log(`Schema: ${result.schemaVersion}`); // 'IFC5'
// result also carries properties, quantities, relationships, spatial
// hierarchy, and decoded point clouds (result.pointClouds)

// `renderer` is an initialized Renderer from @ifc-lite/renderer
const upload = renderer.loadGeometry(result.meshes);
if (upload.ok === false) throw new Error(upload.reason);
```

Geometry extraction uses a Rust-owned imported-geometry program. The synchronous
`extractGeometry` and `extractPointClouds` helpers keep their existing return
shapes and require no initialization. A bundled static JavaScript target is
compiled from the same Rust implementation as the native and WebAssembly entry;
it needs no runtime WebAssembly compilation or dynamic code generation.
Composition, layer provenance, images and point-cloud codecs remain with this
package's existing format adapter. Display buffers preserve the current Float32
staging and Y-up frame while the internal import owner retains original source
coefficients and traversal identities.

## Read a file for an export

`readExportScene(layers)` gives an exporter what a composed file holds: spatial
nodes, elements, product types, checked geometry, stated IFC attributes, typed
values, catalogue entries, ports and materials, with a list of what it left out.
`readEvaluatedExportScene(layers, evaluator)` adds the extruded and revolved solids
that the definitions evaluate to. `ifcxParamEvaluator` makes the evaluator of the
package `ifcx-param`, which this package does not depend on. `exportParametricIfcx`
in `@ifc-lite/create` writes the result as IFC4 or IFC4.3.

## Auto-detect format

For these alternatives, install `@ifc-lite/parser` alongside `@ifc-lite/ifcx`.

When STEP (`.ifc` / `.ifczip`) and IFC5 (`.ifcx`) files are mixed, supply an `ArrayBuffer` (for example from `fetch` as on the [`@ifc-lite/parser`](https://www.npmjs.com/package/@ifc-lite/parser) page) to `parseAuto`:

```typescript
import { parseAuto } from '@ifc-lite/parser';

const parsed = await parseAuto(buffer, {
  onScanReport(report) {
    if (report.completeness !== 'complete') throw new Error(report.completeness);
  },
});
console.log(parsed.format, parsed.data.entityCount);
```

`parseAuto` doesn't check that a STEP file ends properly. A file that was cut off between two records still counts as `complete`. To refuse such files, use `parseModel` for STEP as below.

If you need custom dispatch before parsing an uncompressed buffer (`detectFormat` does not unwrap `.ifczip`), call `detectFormat` with `parseIfcx` and `parseModel`:

```typescript
import { detectFormat, parseIfcx } from '@ifc-lite/ifcx';
import { parseModel } from '@ifc-lite/parser';

const format = detectFormat(buffer);
// 'ifcx' | 'ifc' | 'glb' | '3dm' | 'unknown'

if (format === 'ifcx') {
  console.log((await parseIfcx(buffer)).entityCount);
} else if (format === 'ifc') {
  const { store, report } = await parseModel(buffer);
  if (report.completeness !== 'complete') throw new Error(report.completeness);
  console.log(store.entityCount);
} else {
  throw new Error('Expected IFC or IFCX');
}
```

## Federated layers

IFCX supports overlays — a base file with the geometry, plus one or more layers that add or override properties. The package merges them in priority order:

```typescript
import { parseFederatedIfcx } from '@ifc-lite/ifcx';

const [baseBytes, psetOverlayBytes, scheduleOverlayBytes] = await Promise.all(
  ['architecture.ifcx', 'fire-safety-overlay.ifcx', 'construction-schedule.ifcx'].map(
    async (name) => {
      const response = await fetch(name);
      if (!response.ok) throw new Error(response.statusText);
      return response.arrayBuffer();
    },
  ),
);

const result = await parseFederatedIfcx([
  { buffer: baseBytes, name: 'architecture.ifcx' },
  { buffer: psetOverlayBytes, name: 'fire-safety-overlay.ifcx' },
  { buffer: scheduleOverlayBytes, name: 'construction-schedule.ifcx' },
]);

// Properties from later layers take precedence over earlier ones —
// fire-safety FireRating values overwrite anything in the base.
```

## Write IFCX

The low-level writer (`IfcxWriter` / `exportToIfcx`) lives in this package. For the full IFC-to-IFC5 conversion path (cross-schema, geometry as USD, mutations applied), use `Ifc5Exporter` from `@ifc-lite/export`:

```typescript
import { Ifc5Exporter } from '@ifc-lite/export';

const exporter = new Ifc5Exporter(store, geometryResult);
const ifcx = exporter.export({ includeGeometry: true });
// ifcx.content → IFCX JSON string, save as .ifcx
```

For the low-level `IfcxWriter`, `spatialHierarchy` is a parsed snapshot. If a
`mutationView` changes an `IfcRelAggregates`, `IfcRelNests`, or
`IfcRelContainedInSpatialStructure` record, supply `effectiveSpatialEdges`
containing the **complete** current spatial edge set (`sourceId`, `targetId`,
`relationshipType`). The writer uses those edges to build `children` and raises
an error if it detects such an edit without them. `applyMutations: false` uses
the parsed hierarchy.

## Edit a parametric draft

Use `viewParamDraft(content, paths)` to preview occurrences and
`await applyParamDraftOps(content, ops, host)` to prepare an atomic draft update.
Pass a `ParamWriterHost` for placement and input changes. Moving or deleting an
occurrence needs only the layer stack and draft. The caller checks the revision
and applies the result. See the [draft guide](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/guide/exporting.md#editing-parametric-ifcx-objects-in-a-draft).

## Other exports

- `addIfcxOverlay(baseResult, overlayBuffer, overlayName)` adds one more layer to a `parseFederatedIfcx` result. `parseFederatedIfcx` also takes `maxInheritDepth` (default 10) and `retainOpinions`; with `retainOpinions` the result carries `attributeOpinions`, which `findDivergentAttributes` turns into a list of attributes where layers disagree.
- A `null` child edge removes that child: once no edge in the composed result holds it, it leaves the model with its subtree, except for parts held elsewhere. It goes only if every edge it lost was lost to an explicit `null`. A child displaced by another target on one of its edges always stays, as a root if nothing else holds it, because separate files can use one edge name for different children. A node that never had a parent stays a root, a child that takes its former parent below it becomes the new root, and a type or material that a remaining node inherits stays available to it.
- `bakeLayers(layers)` composes an ordered layer stack (weakest first) into one flat IFCX document without tombstones.
- `computeLayerId`, `computeStackHash`, `canonicalizeLayer` and `canonicalStringify` cover content ids. `canonicalStringify` produces canonical JSON text and `canonicalizeLayer` produces canonical layer bytes. `computeLayerId` hashes those bytes with BLAKE3. `computeStackHash` hashes the ordered layer ids joined by newlines.
- `createProvenanceManifest`, `setProvenance` and `validateProvenance` build, write and check a layer's provenance manifest. `readProvenance` reads it back as a `StoredProvenance`: the fields the v1 schema declares, as far as the stored manifest carries them, with an unreadable author as `undefined` kind and principal, `created` and `intent` optional, and `undefined` when the layer has no manifest. Keys the schema does not declare are not returned. `getProvenance` is deprecated: it returns the stored value unchecked, undeclared keys included.
- Lower-level steps (`composeIfcx`, `extractEntities`, `extractProperties`, `extractGeometry`, `extractPointClouds`, `buildHierarchy`, `LayerStack`, `PathIndex`, `composeFederated`) are exported for callers that build their own pipeline.

## Extensions

Textured IFCX mesh roundtrips use the declared `ifclite::appearance::v1` /
`ifclite::image::v1` extension. Standard USD geometry and IFC owner paths remain
readable without the extension. `parseIfcx` returns per-fragment UVs and shared
RGBA pixels, plus optional original PNG/JPEG bytes retained without decoding.
The shared wire exports are consumed by `@ifc-lite/export`; see
[texture portability](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/guide/exporting.md#ifcx-texture-portability)
for interoperability, allocation limits, and the native structural-only boundary.

IFCX files may carry `ifclite::georeference::v1` on one model node, and `georeferencePaths` names the nodes that do. A writer can ask `checkIfcxGeoreference` whether the parser accepts a value, and declare the attribute with `IFCX_GEOREFERENCE_SCHEMAS`. The parse result's optional `georeferencing` field preserves canonical `IfcProjectedCRS` (`Name`, metre `MapUnit`) and `IfcMapConversion` (`Eastings`, `Northings`, `OrthogonalHeight`, `XAxisAbscissa`, `XAxisOrdinate`, `Scale`) attributes. The viewer maps this into its existing federation alignment and map placement path. Invalid or conflicting placement records fail parsing. If an overlay fails composition or extraction, `addIfcxOverlay` removes the rejected layer so the previous stage remains usable.

## API

See the [Parsing Guide](https://ifclite.dev/docs/guide/parsing/) and [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-liteifcx).

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
