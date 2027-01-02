# @ifc-lite/sdk

Install this package to open a file in a script, read values and change it with `openModel` from `@ifc-lite/sdk/headless`. The scripting SDK for ifc-lite: a single `bim.*` API for BIM automation. One context object exposes querying, properties, mutations, viewer control, exports (CSV, JSON, IFC/STEP, HBJSON, DFJSON), IDS validation, BCF collaboration, clash detection, 2D drawings, schedules, lists, lenses, and element creation. The same API runs embedded in the viewer, connected across tabs, in Node scripts via the CLI (`ifc-lite eval` / `ifc-lite run`), and inside the QuickJS sandbox.

## Install

```bash
npm install @ifc-lite/sdk
```

## Which package for reading and querying?

| Package | Entry point | Job |
|---|---|---|
| [`@ifc-lite/sdk`](https://www.npmjs.com/package/@ifc-lite/sdk) | `openModel` (`@ifc-lite/sdk/headless`) + `bim.query()` | Open a file in a script, read values, change it, check or export in one session |
| [`@ifc-lite/parser`](https://www.npmjs.com/package/@ifc-lite/parser) | `parseModel` | Open STEP or IFCZIP in your own pipeline. Check `report.completeness` before using the store. |
| [`@ifc-lite/query`](https://www.npmjs.com/package/@ifc-lite/query) | `new IfcQuery(store)` | Run fluent or browser SQL queries when you already have an `IfcDataStore` |
| [`@ifc-lite/ifcx`](https://www.npmjs.com/package/@ifc-lite/ifcx) | `parseIfcx` for one file, `parseFederatedIfcx` for several | Read one IFCX file or compose an ordered layer stack. |

## Usage

```ts
import { openModel } from '@ifc-lite/sdk/headless';

const response = await fetch('model.ifc');
if (!response.ok) throw new Error(response.statusText);
const model = await openModel(await response.arrayBuffer());
try {
  if (model.report.completeness !== 'complete') throw new Error('Incomplete or unknown record coverage');
  const walls = model.bim.query().byType('IfcWall').toArray();
  console.log(walls.length);
  console.log(model.capability('store.addDoor'));
} finally {
  model.close();
}
```

`openModel` accepts STEP/IFCZIP bytes, including an exact Node Buffer view, and creates no renderer or geometry runtime. It returns `bim`, the parsed `store`, the structured scan `report`, `capability(operation)`, and an idempotent `close()`. Supply `modelId`, `modelName`, or the parser progress/diagnostic options as needed. File and network I/O remain with your application.

Capability results describe implemented/configured backend operations; input validation and runtime preparation can still fail. Unavailable calls in a model session throw `UnsupportedOperationError` (`code: 'UNSUPPORTED_OPERATION'`, `operation`, `reason`). Retained backend query builders and mutation namespaces refuse calls after close with `HeadlessSessionClosedError` (`code: 'SESSION_CLOSED'`). After close, capability checks report unsupported with a closed-session reason. The returned source store and pure SDK helpers are not revoked by closing the backend session.

Advanced hosts can construct `HeadlessBackend` from this subpath over an existing store, or provide `HeadlessBackendOptions` geometry preparation for Room/Align. MCP retains its existing `HeadlessLikeBackend` constructor and supplies its native preparation through the shared SDK backend. Existing legacy host no-op behavior is preserved; the new model session explicitly refuses unavailable operations.

For embedded or remote contexts, continue using `createBimContext({ backend })` or `createBimContext({ transport })` and the existing transport exports. See the [SDK guide](https://ifclite.dev/docs/guide/scripting-sdk/).


## Namespaces

- `bim.query()` - fluent entity queries by type, property, quantity (`bim.query.byType()` is sandbox-only; use `bim.query().byType(...)` in scripts and apps)
- `bim.model` / `bim.mutate` / `bim.store` - model info, edits, raw store access. Use `bim.model.activeId()` and handle `null` when no model is active (never hardcode `'default'`). Direct SDK property writes can supply an optional IFC datatype: `bim.mutate.setProperty(ref, "Pset_WallCommon", "ThermalTransmittance", 1, "IfcThermalTransmittanceMeasure")`. Declarations are schema-validated and retained through STEP export; omitted datatypes retain existing inference. See the [SDK guide](https://ifclite.dev/docs/guide/scripting-sdk/).
- `bim.store.setPositionalAttribute` / `bim.mutate.setAttribute` - renaming a
  property set (`Name`, index 2) throws `SetRenameConflictError` from
  `@ifc-lite/mutations` when a pending edit or deletion of one of its members
  would land in another set of the new name. Nothing is written; catch it and
  choose another name. New in 15.0.0, see
  [the SDK guide](https://ifclite.dev/docs/guide/scripting-sdk/#renaming-a-property-set-with-pending-edits).
- `bim.store.addWall` / `addColumn` / `addSlab` / `addBeam` / `addSpace` /
  `addRoof` / `addPlate` / `addMember` - ordinary loaded-model creation through
  the shared atomic core. Host adapters compose these existing methods with
  `createOrdinaryStoreBackend(resolveModel)`; the resolver supplies the live
  store, editor and mutation view. Existing strict anchor placement is retained.
- `bim.store.addColumn` / `addBeam` / `addMember` accept canonical parameterised
  `Profile` sections in place of rectangular dimensions. Columns also accept
  storey-local `RefDirection`; dimensions remain metres in every model unit.
- `bim.store.joinWalls(modelId, aExpressId, bExpressId, options?)` - join straight
  walls through the same atomic core as the Model workspace and MCP. Returns
  `IfcRelConnectsPathElements`; `Name`, `priority`, `tolerance` and per-wall
  `priorities` use the existing `WallJoinApplyOptions` contract. Readable hosted
  cuts must fit both joined end faces. The viewer records one undo and remeshes
  both walls; headless export writes the new IFC graph.
- `bim.store.addStair` / `addRailing` - canonical stair/railing parameters in
  storey-local metres. `removeStair(ref)` removes a uniquely owned parent/flight
  pair, retains shared geometry and refuses ambiguous ownership or foreign
  product references. Backend capabilities are optional; unsupported hosts
  refuse explicitly. `replaceElement(ref, storeyId, element)` stages removal
  and canonical creation together, retaining the old graph on late refusal.
  Generic `bim.store.removeEntity(ref)` removes that entity along with its
  uniquely hosted features (`IfcOpeningElement`, `IfcProjectionElement`,
  `IfcSurfaceFeature` and their tie relationships) and uniquely owned shapes,
  placements, and material usages; shared records, filling doors/windows, and
  `IfcRelAggregates` / `IfcRelNests` parts stay in the model. In the headless
  SDK without a viewer (`openModel`, `HeadlessBackend`, CLI scripts, and MCP
  `script_run_mutate`), removing a product (an assembly, or an alignment
  with its segments; no spatial element) whose parts stay behind without a
  living parent logs one `console.warn` (naming up to 10 part ids and telling
  callers to collect parts with `bim.decomposes(ref)` before deleting the parent and remove each with `bim.store.removeEntity(part.ref)`,
  or undo/reopen first). Only deletions, reparenting, or undo performed before
  the next timer turn or session close suppress the warning; later async edits
  cannot retract a warning already printed. The browser viewer, MCP
  `entity_delete`, and direct `@ifc-lite/create` / `StoreEditor` calls do not
  emit this warning.
- `bim.viewer` - selection, visibility, colorization, camera, sections
- `bim.store.addGroup` / `readGroup` / `updateGroup` / `removeGroup` - exact
  generic `IfcGroup` lifecycle in IFC4/IFC4X3 through the shared native owner.
  Member identities include `modelId`, `expressId`, and current `GlobalId`.
  Updates replace the complete explicit `RelatedObjects` list and preserve
  group identity; `[]` removes owned membership edges. Deletion keeps members
  and their other group memberships, and refuses protected dependencies.
  The viewer publishes one Undo batch; unsupported hosts refuse explicitly.
- `bim.export` - `csv`, `json`, `ifc` (STEP), `hbjson`, `dfjson`, `usdz`, `radiance`, `download`
- `bim.ids` / `bim.bcf` / `bim.clash` - validation, collaboration, interference checks
- `bim.drawing` / `bim.list` / `bim.lens` - section cuts and SVG, schedules, rule-based coloring
- `bim.cost` - canonical IFC 5D graph and decimal-string item/value evaluation
- `bim.structural` - read-only structural analysis data (analysis models, members, connections, activities, load and result groups)
- `bim.style` - persistent surface colours written into the model (`apply` / `applyAll`), the exported counterpart of `bim.viewer` colouring
- `bim.georef` - read, set, update and remove georeferencing, write the IfcSite reference position (`setSite`), and `check` / `planFixes` / `fix`. The same doctor is available on its own as `@ifc-lite/sdk/georef-doctor` for hosts that hold georeference edits outside a `bim` session
- `bim.create` / `bim.spaces` / `bim.spatial` / `bim.schedule` / `bim.files` / `bim.events` / `bim.bsdd` / `bim.sandbox`

`bim.on('model:loaded', ({ model }) => …)` is sent once per model, when its data
can be read. A viewer may draw a model before that. Until the event arrives,
`bim.model.list()` can already name the model, with an entity count of 0, and
calls that read or change model data, or that measure, select, isolate, hide or
show elements, also those for another model, can throw
`The model is still being read. Ask again after "model:loaded".` Listen for the
event, and do not start from the first time a model is listed. A model without
IFC data, such as a GLB, a terrain or a point cloud, is announced as well.

Cost reads include pending edits in the session's mutation overlay by default
so `bim.cost.*` matches `bim.export.ifc()`. Pass `{ includeMutations: false }`
to read the cost graph as the file on disk states it. Every STEP reference is
an `EntityRef` (`{ modelId, expressId }`).

Cost authoring hosts can call `resolveLiveOwnerHistoryId(store, editor, view)`
with the editor's `MutablePropertyView` to choose from the effective entity set,
including overlay-created or retyped `IfcOwnerHistory` records. The older
two-argument call remains source-only and skips deleted source records.

Also exported: `BimHost` (viewer side), `RemoteBackend`, `MessagePortTransport`, and the full `IfcCreator` API re-exported from `@ifc-lite/create`.

## Shared headless host reads

Host adapters can import `createQueryAdapter` and `overlayFromView` from `@ifc-lite/sdk/headless`. Supply the parsed store, model ID and getters for the current overlay and mutation view; reads then include pending edits, creations, deletions and relationship changes. CLI and MCP consume this shared implementation. This low-level adapter performs no file I/O and does not initialize geometry.

Raw hosts can compose `HeadlessBackend` with explicit model-ID aliases for compatibility. `openModel` sessions use one model ID. `createQueryAdapter` accepts optional pagination-error and type-property normalization policies so host adapters share the live-read implementation while retaining their existing scalar/error contracts.

Hosts constructing their own `MutablePropertyView` can call `configureSourceMutationView(store, view)` from `@ifc-lite/sdk/headless` to configure source-backed property and quantity extraction. It includes a type definition's own `HasPropertySets`, including IFC2X3 style classes, and preserves occurrence extraction for other entities. Call it before edits so exports retain untouched siblings. `HeadlessBackend` configures this automatically. Stores without source bytes retain their existing view configuration.

## Native Review facts

The pure `@ifc-lite/sdk/review` subpath shares the viewer's native validation
and BCF finding normalization, coordination cards and identity resolution.
Pass actual native reports and model lookup functions to `validationFindings`
and `snapshotFrom`; no analysis or mutation is performed. Native statuses,
historical candidates and collector failures remain distinct. Native
evaluation caps remain incomplete; hiding passing detail rows retains complete
coverage when native evaluated counts cover the population. Existing
model-name card keys do not establish durable source or captured-run identity.
See the [SDK guide](https://ifclite.dev/docs/guide/scripting-sdk/#native-review-normalization).

`clashFindings`, `clashGlobalId`, `clashDisciplineCandidates`, and
`clashOccurrenceKey` share the existing viewer clash projection and occurrence
identity. `savedValidationFacts` projects saved IDS failure rows; callers supply
actual re-examination outcomes. Imported rows remain historical and incomplete,
and discipline candidates remain hints rather than verified responsibilities.

The Review leaf also provides `NativeReviewCaptures` and `readNativeReview` for
real native host producers. Capture starts before evaluation, binds full source
SHA-256 and owner/store/view revision, then retains cloned native facts/counts.
Reads revalidate source ownership, withhold entire out-of-scope target envelopes
and report incomplete/unsupported/bounded coverage. These live captures do not
claim portable historical recovery. See [the native capture contract](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/guide/scripting-sdk.md#native-review-capture-lifecycle).

Native Review capture retention separates 32 pending operations from 32 settled producer/definition/source contexts. Successful reruns replace matching contexts; failures abandon pending reservations and preserve earlier matching facts as historical evidence. Distinct-context eviction reports unknown omitted history rather than complete coverage. Operation ordering is established before source proof awaits. See [the retention and failure contract](https://github.com/LTplus-AG/ifc-lite/blob/main/docs/guide/scripting-sdk.md#native-review-capture-lifecycle).

### Portable saved evidence

The `@ifc-lite/sdk/review` entry point owns the existing viewer saved-analysis
and saved-validation wire contracts. `decodeSavedAnalysisRun` validates a saved
analysis run, and `validateSavedReport` validates an IDS, rules, or manual report
envelope. The same contracts are used by viewer save, backup import, and report
validation. Import validation preserves the original report dates, source
identities, coverage gaps, and unknown or stale freshness.

`bindSavedAnalysisModels` requires an unambiguous source match and the caller's
actual edit and placement evidence. A payload join key or model name is not a
durable model identity. Parsing a manual report retains historical answers;
it does not run a checklist or resolve a finding. These codecs do not persist
reports, change model state, or certify that an imported report was executed.


Native host adapters supply `createNativeReviewIdentityTable(store)` alongside
actual source/owner/revision capabilities. The table preserves every columnar
EXPRESS/GlobalId row and its owning StringTable, including duplicates; callers
revalidate physical references and apply bounded enumeration. It never creates
an editor or reparses a source entity. `readPortableReview` reads supplied saved
wire formats as imported historical evidence, independently of captured native
execution; full-source matching does not promote execution or coverage claims.

`readPortableReview(captures, liveModels, request, allowed)` projects supplied
`savedAnalysisRuns` and `savedValidationReports` through the same codecs and
normalizers. `records` preserves bounded original native counts, definitions,
coverage, placement/frame and provenance; `bindings` reports source/element
identity separately. Bound imported cards use the verified full source hash plus
IFC GlobalId, so renaming or reordering models does not change their identity and
the same GlobalId in different source files remains distinct. This binding does
not attest saved placement, a new native execution, freshness or a human decision.
Legacy name-based card keys remain for callers without verified source identity.

Supplied analysis libraries advertise only the record kinds they contain. An
explicit empty saved-validation-report collection declares available empty
validation history; an empty mixed analysis library declares neither validation
nor clash history. `bounds.knownFindings` counts only supplied historical rows,
not unprovided source kinds or independently evaluated native coverage. Source
states distinguish unavailable evidence from an available empty collection.

Portable `bounds` describe the supplied finding inventory, while cards and totals describe only the visible rows. A zero row limit retains the original records and reports hidden findings. Saved omissions, source gaps, truncated clash/IDS evaluation, or missing failed detail keep complete inventory and omission counts unknown and `presentationComplete` false; imported evidence never establishes complete native coverage.
Non-IDS saved report kinds retain their original records but expose `unsupported-kind` binding and no projected findings; a matching model source alone does not certify manual element identity or evaluation.

## Links

- Docs: https://ifclite.dev/docs/
- Source: https://github.com/LTplus-AG/ifc-lite

## License

MPL-2.0
