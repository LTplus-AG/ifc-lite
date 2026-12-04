# ifcx-param in ifc-lite: implementation plan

Status: draft, December 2026. This plan covers ifc-lite only and binds no other implementation. The
standard is described in the [proposal](proposal.md), the [spec sketch](spec-sketch.md) and [ADRs
0001 to 0018](adr/README.md); ifc-lite decisions are in
[adr/implementation/](adr/README.md#implementation-decisions-ifc-lite). Nothing here has been built.
File and line references are to the ifc-lite repository as of December 2026; "proposed" marks a
file that does not exist yet.

Words used in their plain sense: a **module** is a unit of code with an **interface**
(what callers see) and an **implementation** (what they do not). A module has **depth**
when a small interface hides a lot of behaviour. A **seam** is the place where one module
can be swapped for another; an **adapter** translates between a module and the outside
format. **Leverage** is existing code we reuse; **locality** means one change touches one
module.

## Modules

```
            authoring surfaces (ADR 0020)
  text form | flex panel | grips (v1.1) | node graph, MCP (M5)
                     │ definitions (text or AST), values
                     ▼
  ┌──────────────────────────────────────────────────┐
  │ rust/param (reference evaluator)                 │
  │ resolve + typecheck + resource profile → evaluate│
  │ evaluate(def, values, context) → records,        │
  │   properties, outputs, diagnostics, hashes       │
  └──────────────┬───────────────────────────────────┘
                 │ procedural records (ADR 0005)
                 ▼
  rust/geometry: existing public decoder-free API → mesh
                 │
  ┌──────────────┴─────────────────────────────────────┐
  │ packages/param-runtime: bindings, order, cache,    │
  │ evaluator worker client, Evaluator implementation  │
  └──────┬───────────────────┬───────────────────┬─────┘
         ▼                   ▼                   ▼
  IFCX adapter         IFC export adapter    collab (Y.Doc keys)
  (packages/ifcx,      (packages/create,
   Evaluator interface) sibling emit modules)
```

| Module | Interface | Owns | Status |
|---|---|---|---|
| `rust/param` | resolve, evaluate, migrate | language, units, reference math library, op graph, `use`, tables, limits, migrations, every ifcx-param hash | proposed |
| `rust/geometry` | existing public decoder-free API | meshing of records | exists |
| `packages/param-runtime` | evaluate requests, preview, commit | binding graph, order, result cache, worker client, `src/ifcx-evaluator.ts` | proposed |
| `packages/ifcx` (adapter) | `Evaluator` interface in parse options; key mapping | `ifcxparam::*` keys, `inputs-hash.ts`, baked-node verifier | extends existing |
| `packages/create` (export adapter) | IFC4 and IFC4.3 emit modules | types, maps, library references, keyed GlobalIds | extends existing |
| `packages/param-ts` | same data shapes as `rust/param` | second evaluator | proposed (M4 parity) |

What callers learn:

- Callers of `rust/param` learn one data shape (definition, values, context) and one result
  shape. They never see STEP, the mesher or composition.
- The IFCX adapter is the only place that knows IFCX keys. Unsettled IFCX alpha details
  (`null` versus `DELETE`, the post-alpha component form) stay there.
- param-runtime is the only place that knows evaluation order, caching and the worker.
- `rust/param` is the only place that turns records into geometry API calls.

`rust/param` is created as a crate in M0 ([publishing](#publishing-the-crate)); the npm
package and Python wheel of the evaluator and suite follow in M1d. Its dependency weight is
an engineering risk ([below](#engineering-risks)).

**Second evaluator.** `packages/param-ts` is the second evaluator of
[ADR 0013](adr/0013-conformance-and-second-implementation.md). Milestone exits up to M3 need
`rust/param` and the suite. `param-ts` grows alongside; record-level parity over the whole
suite is an M4 exit. It shares the normative math, so it does not count as an external
implementation; a formal submission needs one implementer outside ifc-lite to pass the
catalog suite.

**Hashing in two languages.** `rust/param` is the source of truth for every ifcx-param hash, with
one exception: readers without an evaluator need document digests, `inputsHash` and `outputDigest`
(the baked-node verifier) in TypeScript (`packages/ifcx`), so those hashes are also computed there.
No RFC 8785 canonicaliser exists in either language today (`packages/ifcx/src/canonical.ts` does NFC
plus blake3), so M0 adds one in Rust and one in TypeScript, both gated on one shared vector file.
This exception sits against the repository's Rust-first rule. `packages/param-ts` is a second
exception, for the second evaluator above.

## Seams and code paths

### Geometry through the public API

`rust/param` calls what `rust/geometry` already exports. The public `ClippingProcessor::new()`
assumes metres (`length_unit_scale` 1.0, `epsilon` 1e-6, `csg/mod.rs`) and its unit-scale
constructor is crate-private (`csg/consolidate.rs`), so `rust/param` must pass metres. It uses the
`nalgebra` types `lib.rs` re-exports, not its own `nalgebra` dependency:

| Op | Call | Where | Failure |
|---|---|---|---|
| `extrude`, `block` | `extrude_profile(&Profile2D, depth, Option<Matrix4<f64>>) -> Result<Mesh>` | `rust/geometry/src/extrusion.rs`, re-exported from `lib.rs` | `Err` |
| `difference` | `ClippingProcessor::subtract_operand` (plain weld, boolean-operand path) | `csg/mod.rs` | some `GroupCut::Rejected` variants (`GroupReject` in `csg/group_cut.rs`), see below |
| clip planes | `ClippingProcessor::clip_mesh(&Mesh, &Plane) -> Result<Mesh>`; keeps front triangles and splits straddlers, does not cap the cut | `csg/mod.rs` | `Err` |
| `union` | `kernel::mesh_bridge::union` | `kernel/mesh_bridge.rs` | budget trip, see below |
| `revolve` | none; `rust/param` tessellates it under the [segment-count rule](spec-sketch.md#tessellation) | proposed | |
| `mesh` | none; `rust/param` transforms the supplied points and appends them, with no boolean ([Supplied meshes](spec-sketch.md#supplied-meshes)) | proposed | |

`subtract_mesh` (`csg/mod.rs`) applies the opening weld the void router needs; it serves host
openings from M2 and is not used for `difference`. `GroupCut::Cut` and `Retessellated` count as
success. `GroupCut` is `#[must_use]` (`csg/group_cut.rs`). `Rejected(NoOverlap)` (an empty operand
or one that misses the base's bounds) means result = base, and `Rejected(EmptyHost)` means result =
empty (`subtract_single` in `csg/mod.rs`): a hole that moves outside the body is a valid result.
`Rejected(BudgetTripped)` (same function) leaves the instance pending ([ADR
0017](adr/0017-resource-limits.md)). Only `Nonconforming`, `InvalidOutput` and `GateRejected` are
evaluation failures. A clip plane on a solid yields an open mesh, so capping is `rust/param` work or
a later geometry API addition (M3 uses clips). The kernel-level `subtract` and `union` return an
empty `Mesh` when the kernel budget trips (`kernel/mesh_bridge.rs`). `union` calls `budget::begin()`
first, and `kernel::budget::tripped()` is public and, outside an element scope, stays set until the next `begin()`
(`kernel/budget.rs`), so a caller can read it right after `union`. `ClippingProcessor::union_mesh`
(`csg/union.rs`) instead degrades to a plain merge and records a `BoolFailure` readable through
`take_failures()` (`csg/mod.rs`). M0 picks one union entry for both `difference` and `union`.
`Profile2D` is public (re-exported from `lib.rs`), but the `profile` module is `pub(crate)`
(`lib.rs`), so `create_rectangle` and `create_circle` (`profile.rs`) are not reachable; `rust/param`
builds profiles itself. Mesh positions are `f32` (`Mesh::positions` in `mesh.rs`). None of these
calls is exported through `rust/wasm-bindings`. The program constructors stay crate-private
(`program/mod.rs`). There is no STEP fallback: the STEP re-mesh path refuses IFCX stores
(`remeshHeld` in `apps/viewer/src/lib/remesh/remesh-service.ts`).

None of these calls has been run for this plan, natively or on wasm32; the M0 wasm32 check
is the first run.

### Evaluator interface and worker client

`@ifc-lite/ifcx` depends only on `@ifc-lite/data`, `@ifc-lite/mutations`, `@ifc-lite/pointcloud` and
`@noble/hashes` (`packages/ifcx/package.json`), and meshes through a small generated kernel
(`createImportedGeometryKernel` in `packages/ifcx/src/generated/imported-geometry-static.js`, wrapped
by `imported-kernel.ts`). It must not pull in the
full `@ifc-lite/wasm`. So `packages/ifcx` declares an async `Evaluator` interface in its parse
options. The implementing module is `packages/param-runtime/src/ifcx-evaluator.ts` (proposed), which
depends on `@ifc-lite/ifcx` types and wraps the worker client. Loaders (viewer ingest, CLI) inject
it. The `evaluator` option goes on `IfcxParseOptions` (`packages/ifcx/src/parse-result.ts`) so it
reaches all three entries; PRs c and d below stage its export. With none injected, a reader shows
baked geometry and compares
`inputsHash`, computed by `packages/ifcx/src/param/inputs-hash.ts` (proposed). These loaders inject
none: `loadIfcModelFromBytes` in `packages/mcp/src/loader.ts`, `elementsFromIfcx` in
`packages/clash/src/adapters/ifcx.ts`, and the two `parseIfcxViewerModel` calls in `startCollab`
(`apps/viewer/src/store/slices/collabSlice.ts`): the owner seed, and the parser passed to
`createRoomReconstructor`, which `reconstructSlot` in `apps/viewer/src/lib/collab/room-reconstruct.ts`
calls.

The geometry worker pool does not fit: it serves one streaming STEP load (module docs of
`packages/geometry/src/geometry-parallel.ts`). IFCX parses on the main thread through a dynamic
import of `@ifc-lite/ifcx` (`parseIfcxViewerModel` in
`apps/viewer/src/hooks/ingest/viewerModelIngest.ts`). The client follows `RemeshClient`
(`packages/geometry/src/remesh/remesh-client.ts`): one long-lived worker, answers in request order,
a deadline that kills the worker because a wasm call cannot be interrupted. Files
`evaluator-client.ts`, `evaluator-protocol.ts`, `evaluator.worker.ts` and `evaluator-core.ts` under
`packages/param-runtime/src/evaluator/` mirror the four `remesh-*` files in
`packages/geometry/src/remesh/`. Requests carry definition bytes by digest, resolved values and
context, and the bake profile; results carry meshes as typed arrays, the derived record and
diagnostics.

### One evaluation seam in a shared finalize step

In `packages/ifcx/src/index.ts`, `parseIfcx` composes with `composeIfcx` and repeats the extraction
phases inline, `extractImportedScene` included. `parseFederatedIfcx` and `addIfcxOverlay` compose
with `composeFederated` and end in the synchronous `finalizeFederatedResult`. M0.5 extracts one
async finalize that all three call and puts the seam there: after composition, before
`extractImportedScene`. Evaluated meshes are appended as `MeshData`, not re-encoded as
`usd::usdgeom::mesh` nodes. For a re-evaluated occurrence the finalize step masks the occurrence's
reference to its stale baked node in the extraction view, so `node_reply` in
`rust/imported-geometry/src/graph.rs` does not extract it a second time; it never removes the baked
node, which other occurrences may share. An evaluator failure degrades to the stored body plus a
diagnostic. `addIfcxOverlay` keeps its rollback, which also covers errors thrown in finalize; its
finalize call becomes `return await` so an async rejection reaches that `catch`. The shared core returns the
`IfcxParseResult` fields; the federated wrapper adds `pathToLayers`, opinions and `layerStack` in
`finalizeFederatedResult`. `parseIfcx` runs `extractGeoreference` before compose reports 100% and
the federated path after it, so `parseIfcx`'s progress order may shift by one event. Moving the
phases out shrinks `index.ts`, so PR a lowers its entry in `scripts/module-size-allowlist.txt` with
`pnpm lint:module-size-baseline`.

### How the viewer loads layers

The viewer never calls `addIfcxOverlay`; `packages/parser/src/index.ts:99` only re-exports
it. A layer commit goes through `addIfcxOverlays`
(`apps/viewer/src/hooks/useIfcFederation.ts:415`, called from
`apps/viewer/src/lib/layers/draft-workflow.ts:27`), which re-runs `loadFile` as a primary
reset with the whole stack (`useIfcFederation.ts:476`). `loadFile` composes through
`composeIfcxViewerModel` (`apps/viewer/src/hooks/useIfcLoader.ts:1002`,
`apps/viewer/src/hooks/ingest/federatedIfcxComposition.ts:34-40`), which calls
`parseFederatedIfcx`. Every commit re-parses, recomposes and re-uploads the model. M0
measures that cost; if it misses the target set at M0.5, M1c adds incremental recompose.

### Layer hashing, bake and verification

Derived records, `baked` markers and mesh payloads are ordinary layer data, so canonical
layer hashing (`packages/ifcx/src/canonical.ts`) is unchanged. `BAKE_STRIPPED_PREFIXES`
(`packages/ifcx/src/bake.ts:28`) strips `ifclite::derived`, which `ifcxparam::derived`
does not match; a test will pin that. `materializeNode` (`bake.ts:86`) resolves `inherits`
into plain attributes; a param-aware path will keep the type node, the occurrence's
`inherits` and own attributes. One verifier, `checkBakedNodes` (proposed, `packages/ifcx`),
recomputes each baked child's digest against its path, marker and record within the intake
limits. It runs in `packages/collab-server/src/layer-registry.ts`, `layer-registry-fs.ts`,
`packages/cli/src/commands/layer-store.ts` and `apps/viewer/src/lib/layers/browser-store.ts`,
and before analysis or export; a mismatch withholds that geometry. The merge rule lands in
`packages/merge/src/component-state.ts`.

### IFC export adapter

No IFCX to STEP writer exists. `rust/export` re-serialises a parsed STEP buffer,
`packages/export` overlays a source buffer, and `rust/export/src/ifc5.rs` goes the other way.
The only from-scratch STEP writer is `IfcCreator` (`packages/create/src/ifc-creator.ts:75`).
It emits `IfcRelVoidsElement` (`:2680`), `IfcRelAssociatesMaterial` (`:2173`),
`IfcMaterialLayerSet` (`:1672`), `IfcRelNests` (`:1880`) and, through
`ifc-creator-relationships.ts:72`, `IfcRelFillsElement`. Its product bodies are
`IfcExtrudedAreaSolid` (`:481`, `:2395`); its only tessellated body is the IFC4X3 terrain
`IfcTriangulatedIrregularNetwork` (`ifc-creator-terrain.ts:166`), and it has no general
`IfcTriangulatedFaceSet` writer, no type products, `IfcRepresentationMap`, `IfcMappedItem`, `IfcRelDefinesByType`, library references,
classification references, `IfcMaterialLayerSetUsage` or `IfcMaterialProfileSet`.
`Placement3D` cannot express a mirrored transform (`packages/create/src/types.ts:23-27`) and
`GuidSource` takes no arguments (`types.ts:619`), so it cannot mint keyed GlobalIds.
`ifc-creator.ts` is at its 2804-line budget (`scripts/module-size-allowlist.txt:160`), so
additions go in sibling `ctx.emit` modules. `@ifc-lite/create` depends on `@ifc-lite/export`
(`packages/create/package.json:25`), so the adapter cannot live in `packages/export`.

### Collab and merge

Parameter values are ordinary attributes in the per-entity `attributes` map
(`packages/collab/src/doc/schema.ts:61`). Concurrent edits to different parameters merge; the same
parameter is last-writer-wins. A merge that changes a node's inputs keeps its derived record and
marks it stale; the rule lands beside the skip of `ifclite::derived`
(`packages/merge/src/component-state.ts:257`). Publish scopes come from the last key segment
(`packages/cli/src/commands/layer-publish.ts:92-95`), so a rebake asks for `model.mutate:derived`
and `model.mutate:mesh`; a writer allowed to edit a node's parameters holds those two scopes for
that node and its baked children. The Y.Doc holds geometry references only
(`packages/collab/src/doc/geometry.ts:4-10`). The IFCX seed copies every attribute except the
tombstone (`packages/collab/src/snapshot/from-ifcx.ts:149-166`), so stripping mesh payloads from the
seed is an M1c work item. `packages/collab/src/geometry/parametric.ts` and `determinism.ts` are a
second TS mesher, public through `packages/collab/src/geometry/index.ts:8-9`; M1c deletes both and
the `'parametric'` member of `GeometryType` (`packages/collab/src/doc/geometry.ts:16`), with a
changeset and an update of `scripts/api-surface.json` (repository guidelines).

### Type nodes and properties in ifc-lite

ifc-lite resolves only architectural classes as types (`packages/data/src/types.ts`), so the
basin and elbow type nodes in `catalog-products.ifcx` parse as occurrences. Type-node
geometry is suppressed only for STEP-derived types. The property extractor skips every
`ifclite::` key except `ifclite::classifications` (`packages/ifcx/src/property-extractor.ts:165`),
but not `ifcxparam::` keys: parsing `catalog-products.ifcx` turns the pin, catalog fields,
derived record, bake profile and value keys into property sets. All three are M1a work items.

### Hosts, joins and diagnostics (v1.1, v1.2)

hello-wall (`apps/viewer/public/samples/hello-wall.ifcx`) stores the wall already cut, and invisible
frames are not eligible for meshing (`node_reply` in `rust/imported-geometry/src/graph.rs`), so
ifc-lite subtracts nothing at load. M2 adds `BodyBase`/`Body` cutting as in [ADR
0009](adr/0009-object-interface-anchors-ports-voids.md). The wall-join module writes STEP and
refuses IFC5 (`wallJoinRefusal` in `apps/viewer/src/store/slices/mutation-wall-joins.ts`), so M3
adds an IFCX-native join seam. The Rust layer slicer (`material_layer_index.rs` in `rust/geometry`)
refuses layers with offsets or taper, which M3 layer sets need. `rust/param` diagnostics go to the
load diagnostics and the property panel. `IfcxParseResult` has no diagnostics field
(`packages/ifcx/src/parse-result.ts`) and the IFCX branch never sets `loadDiagnostics`
(`apps/viewer/src/hooks/useIfcLoader.ts` sets it only from the STEP stream), so PR c adds a
`diagnostics` field. `useIfcLoader.ts` is near its budget (its entry in
`scripts/module-size-allowlist.txt`), so IFCX milestones, evaluator injection and diagnostic
plumbing go in `hooks/ingest/viewerModelIngest.ts` or `federatedIfcxComposition.ts`.

### Importers and CLI (M1b)

The ETIM MC importer reads a manufacturer's MC data into a definition's classification,
inputs, ports and a catalog package. A batch CLI writes catalog rows and bakes them into IFCX
type nodes without a viewer. IFC type recovery (M5) lifts `IfcTypeProduct` with
`IfcParameterizedProfileDef` content and repeated mapped geometry into definitions where the
mapping is exact. All three are ifc-lite tools; the standard defines only the host exchange
contract ([ADR 0014](adr/0014-importers.md)). Formula parsing must be bounded and must never
interpolate text into a host expression; no parser does this yet.

### Leverage

The kernel's public decoder-free API; IFCX composition with `inherits`
(`packages/ifcx/src/composition.ts`); the layer model; the
`RemeshClient` worker pattern; GPU instancing (`packages/renderer/src/gpu-instance-pool.ts`),
which IFCX ingest does not use yet; the viewer's grip and property-card patterns; the flow
node graph; the MCP tool surface; `IfcCreator` for STEP output.

## M0 specification deliverables

M0 writes the normative text and vectors; the [spec sketch](spec-sketch.md) shows the shapes.

0. **ISO 16757 comparison (before any language detail is frozen).** Author the silencer
   worked example of ISO 16757-5 and a manufacturer's VDI 3805 rectangular silencer as
   ifcx-param definitions and measure what [the proposal](proposal.md#iso-16757-and-vdi-3805)
   lists. Confirm the envelope mapping to the ISO 16757-2 space types in
   [Envelopes](spec-sketch.md#envelopes).
1. **Reference math library.** Choose by experiment between a pure-Rust crate
   pinned by exact version and reviewed on its non-FMA path (pxfm 0.1.30 is the candidate; it
   is not in `Cargo.lock`) and a hand port of `sin`, `cos`, `tan` and `atan2`. Ship it as
   Rust source and as a small wasm module that `param-ts` loads. Record the choice in
   [ADR 0004](adr/0004-numeric-determinism.md). The only `libm` in the lock is 0.2.16; the
   repository's wasm32 and native mesh manifests already differ by libm trig in normals
   (`docs/architecture/mesh-determinism.md`, "Known gap: libm trig ULP").
2. **Wire schemas.** Versioned schemas for definition and data package documents, both
   identified by `id` and `version`, with `form: source | canonical`, required and optional
   keys, unknown fields, and which fields take expressions. A standalone core schema for
   the fixed carrier keys and the exact generated-schema projection.
3. **Text grammar and lowering.** Lexing, escapes, precedence, member paths, lists,
   records, lambdas, and the [lowering rules](spec-sketch.md#lowering) already decided:
   literals to `lit` with SI double and dimension, minus folded into literals, enum members
   to typed `lit`, names to `ref`, and unit names per [lowering rule 6](spec-sketch.md#lowering).
4. **Type and numeric annex.** Operator signatures, branch unification, integer overflow,
   floor division, signed zero, the `deg` constant, `pow` multiplication order, and the
   full unit table with catalog units and a compound-unit grammar (`kg/m3`, `W/(m2.K)`);
   temperature differences only.
5. **Builtin catalogue.** Overloads, `lookup` (role `lookup` columns only; key order, ties,
   misses), the `format` pattern grammar with round-half-even on the exact decimal,
   `roundTo`, `approx`, `isSet`, golden boundary vectors.
6. **Value resolution table.** Own versus inherited scope, multi-inheritance conflicts,
   optional inputs and `null` cells, precedence of defaults, rows, slot values and
   overrides, no-row and ambiguous-row behaviour, migration order, with error codes and a
   fixture bundle. Flex cases run without carrier row validation.
7. **Evaluation order and diagnostics.** One typed DAG across derived values, ops and
   bindings; stable error codes and field paths; no partial writes.
8. **Op catalogue.** Every v1.0 op, the `mesh` op included, with fields, defaults, id rules, `when`, `switch`, the
   success and failure variants of each geometry call, and revolve orientation. It fixes the
   [segment-count rule](spec-sketch.md#tessellation) and the [mesh rules](spec-sketch.md#meshes)
   Part 1 of the sketch marks as a placeholder.
9. **Transform equations, identity fixtures and use-site addresses.** Matrix convention,
   reflection and winding per record kind; canonical name bytes for child paths and
   GlobalIds, repeat keys included.
10. **Hash preimages and record schema.** Exact bytes for both digests, `inputsHash`,
    `sourceHash`, `outputDigest` over own attributes in layer-composed form, the stamp's
    `dependencies`, the body key and baked paths; vectors for a metadata-only repin,
    inherited values, nested versions per use site, data packages and bake profiles.
11. **Worked example vectors.** Records and material partition for the basin and the elbow.
12. **Expression and structure limits.** Counting rules and the static recurrence with
    provisional numbers; vectors generated from the table. Kernel weights follow in M1a.
13. **RFC 8785 canonicaliser** in Rust and TypeScript, gated on one shared vector file.
14. **Kernel `union` budget trip.** Prove with a test that `union` followed by
    `budget::tripped()` distinguishes a trip from an empty result; change the kernel only if
    it does not.
15. **Settable-attribute allowlist.** The closed per-class list of IFC attributes `ifc.type`
    and `ifc.occurrence` may set ([Annex C item 7](spec-sketch.md#annex-c-open-items)); M1d
    export uses it.

M1b adds tables, packages, ports and the baked-only port validation contract. M1d confirms the
draft [export mapping](export-ifc4.md), publishes an expected IFC4 export of the catalog example
with its IDS, pins the validation rules version and checks the IFC4 export against the
EN 17549-2 subset.
M2 adds host cut fixtures, 2D, datums, view cuts, the 1.1 ops and builtins; M3 paths, joins and `profileSet`; M4
generative identity.

## Milestones

Sizes S, M, L, XL. No calendar is set.
Every milestone ends with conformance cases, an example file and an ifc-lite demo.

### Export acceptance bar

The M1d exit uses the [export acceptance](adr/0012-ifc4-export.md#export-acceptance)
criterion plus one ifc-lite check: two exports of the same model give identical GlobalIds.

| M | Release | Scope | Exit criteria | Size | Main cost |
|---|---|---|---|---|---|
| M0 | v1.0 | The [M0 deliverables](#m0-specification-deliverables), starting with the ISO 16757 comparison; PRs m0a to m0e creating `rust/param` for expressions, units and errors with the reference math library; conformance runner. Risk reducers: commit cost through `addIfcxOverlays` on an existing IFCX stack; a wasm32 check of `extrude_profile`, `subtract_operand`, `clip_mesh`, `union` and a prototype revolve against native; a TS test that two payloads at one body key get different baked paths. | ISO 16757 comparison reported. Math library chosen and recorded, licence checked. Crate on crates.io with an API snapshot. Rust passes the expression, unit, error and expression-limit suite. Grammar round-trips every v1.0 example. The wasm32 report says which ops the API serves; uncovered ops move to the release that needs them. Degraded-boolean policy decided. Commit cost recorded. | L | Language breadth; math library |
| M0.5 | v1.0 | Vertical slice: one extrude definition, two length inputs, no tables, delivered as the [PR list](#m05-pull-requests). Informal engagement with the IFC5 group. | Every PR passes its gates. Determinism pins on x86_64, arm64 and wasm32 from b0. IFCX load probe numbers, before and after the change. Targets set from them. | M | wasm surface, worker, finalize refactor |
| M1a | v1.0 | Core: definitions, typed and optional values with allowed lists and segmented steps, core and generated schemas, `use`, the `mesh` op and embedded meshes, materials, `when` and the `switch` op, geometric types, parameter ids, `ui`, classification, hashes and stamp dependencies, baked bodies, stale handling, `checkBakedNodes`, resolution and trust, resource profile with kernel weights. Revolve tessellation. Extension shape checks and duplicate-key rejection; stale detection from composed inputs, placement and stamps; root filtering of removed nodes. ifc-lite: MEP type classes as types, type-node geometry suppressed, parameter values as properties, `unverified` reader status in the viewer. | A definition without tables renders as instances via `loadFile` at `models.size` 1 and N. Stale detection by `inputsHash` without an evaluator. Rust passes the record suite for M1a scope. Every M1a semantic limit has a case. `catalog-products.ifcx` read baked-only: `DefinesByType` for its MEP types, verifier passes, zero reference validator errors. Nothing here needs M1b. | XL + L | Breadth of the core and the record suite |
| M1b | v1.0 | Catalog: tables and data packages, `lookup`, package identity checks, ports with codes and cable fields, baked-only port validation contract, `Clearance` envelopes with `cutOut`, catalog roles and accessories, `frameConvention` lint, package splitting. Three ETIM MC reference definitions, for classes picked by ETIM or another third party; until a third party picks them, three provisional classes chosen by ifc-lite, marked provisional and swapped before v1.0 is announced. ETIM MC importer (exchange format unverified). Batch CLI that writes rows and bakes types. Draft host exchange contract schema. Legal review of the output grant before the first published definitions. | `catalog-products.ifcx` evaluates and its stamps match. A package change (article, GTIN, status) repins type nodes and changes no definition pin and no `sourceHash`. The basin and its package render in the viewer. Three ETIM MC definitions pass their flex cases; the importer and the batch CLI produce them from MC data. Contract draft published. | L | Table semantics, ETIM mapping, importer |
| M1c | v1.0 | Runtime and collab: binding graph, cache, CRDT merge and scope rules, seed without mesh payloads, deletion of collab `parametric.ts` and `determinism.ts`, IFCX instancing in ingest, incremental recompose if commit cost misses. | A parameter edit merges across two peers. Equal baked nodes upload once. Commit cost meets the M0.5 target. | L | Recompose and instancing |
| M1d | v1.0 | The draft [export mapping](export-ifc4.md) confirmed first; an expected IFC4 export of the catalog example published with its IDS; the validation rules version pinned; export applying the M0 settable-attribute allowlist, and ISO 10303-21 string encoding; IFC4 and IFC4.3 export in sibling modules beside `IfcCreator`, checked against the EN 17549-2 subset; viewer flex panel; npm package and wheel. **v1.0 is announced at this exit.** | The [export acceptance bar](#export-acceptance-bar) holds for the v1.0 reference definitions (basin, elbow, three ETIM MC classes). | L | `IfcCreator` gaps |
| M2 | v1.1 | Hosted openings: parent hosting, `BodyBase`/`Body` cutting, cut pending detection from composed voids, placements and cut stamps, keeping the old host body until the party that wrote the host recuts, datums, voids, the ops `place`, `mirror` and `element` and the builtins `switch`, `len`, `at`, `sum` and `flatten`, with their specification (what the ops produce, the builtins' signatures, empty `sum`; [Annex C](spec-sketch.md#annex-c-open-items) items 4 and 6), keyed `repeat` producing shared-use children, authored 2D, grips. Tests datums on a set of door, window and casework products, not yet chosen. | A door in a plain IFCX wall cuts it, re-cuts on move and thickness change, and exports uncut with openings. Plan symbol from authored 2D. Datum report. | XL | Mesh-operand booleans, re-cut writer |
| M3 | v1.2 | Paths and path functions, `get`, lambdas with `range` and `map`, `sweep`, `sweepLayers`, `polyline3`, the `Axis` identifier, layer and profile sets, `level` and `joins` contexts, join records, IFCX-native join seam. | Wall and railing along a polyline; L joins resolve in evaluation; `sourceHash` changes when a neighbour does. | L | Sweeps, clips, joins |
| M4 | v1.3 | `repeat` over `element`, frame datums with `in`, and `rotate`; curtain wall, stair, stud frame. Report the cases the core cannot express. | Data on a generated panel survives a count change. `param-ts` at record-level parity over the whole suite. | L | Identity rules; second evaluator |
| M5 | after v1.0, each item with the release that needs it | Static index, yanks, upgrade tool with migrations, signing and authenticated revocation, IFC2x3 export, node graph round trip, MCP tools with publish confirmation, table editor, final host exchange contract, IFC type recovery. | A definition published, pinned, upgraded and migrated across two versions. A host exchange document loads as a definition with baked types. IFC2x3 export opens in a third-party viewer with stated losses. | XL | Index, migrations, importers |
| M6 | after the gate | Proposal to buildingSMART: spec, suite, implementations, key rename migration. | The conditions [before a formal submission](proposal.md#before-a-formal-submission) are met. | M | Process and review |

## Publishing the crate

`ifc-lite-wasm` is published to crates.io (`CRATES` in `scripts/lib/crates-io.mjs`), and a published
crate's dependencies must already exist there; the landxml release failed on exactly this (the
`ifc-lite-landxml` comment in `CRATES`). The crate is named `ifc-lite-param`: every `CRATES` entry
must match `^ifc-lite-` (the crate list test in `scripts/check-rust-semver.test.mjs`). PR m0a adds
it to the workspace `members`, appends it to `CRATES` after `ifc-lite-geometry-runtime`, raises
`CRATE_FLOOR` to 10 in `scripts/check-rust-api-surface.mjs` and `scripts/check-rust-semver.mjs`
(their `CRATE_FLOOR` tests assert that `CRATES.slice(0, -1)` trips the floor), adds an API surface
snapshot (`pnpm check:rust-api-surface`) and the `rust/param` perf-sensitive line in the repository
guidelines. Appending matters: a new crate's first publish cannot use trusted publishing (the
`ifc-lite-export` comment in `CRATES`), and the release stops at the first failed publish
(`publishAllCrates` in `scripts/release-crates.mjs`), so a crate placed ahead of `ifc-lite-wasm`
before its bootstrap would strand every crate after it; the house precedent is to put it last
(`ifc-lite-geometry-runtime`, last in `CRATES`). A maintainer first-publishes it by hand between
m0a's merge and the next release. PR b moves it ahead of `ifc-lite-wasm` when it makes
`rust/wasm-bindings` depend on it.

## M0.5 pull requests

In this order. Gate names are the repository's own checks (`package.json`, the repository
guidelines). PRs m0a to m0e land in M0; b0 extends them. CI runs the revert oracle on every frontend
or Rust PR unless the maintainer-only `revert-oracle-exempt` label is set (`revert-oracle` job in
`.github/workflows/test.yml`). A whole-crate revert is INCONCLUSIVE for Rust (`classifyDiff` in
`scripts/lib/revert-oracle.mjs`) and a behaviour-preserving refactor is UNOBSERVED, so every PR
below that needs it commits an oracle manifest, `tests/evidence/<slug>/oracle.json` with a patch
(issue 7955: `key` an added production file, `mutation`, `test`; `discoverOracles` in
`scripts/revert-oracle-discover.mjs`).

| # | PR | Size | Gates |
|---|---|---|---|
| m0a | `ifc-lite-param` skeleton and publish plumbing above | ~250 lines | workspace `members`; `CRATES` appended last; both `CRATE_FLOOR` constants at 10; `pnpm check:rust-api-surface`; `cargo clippy --workspace --all-targets -- -D warnings` (`rust-tests` job in `.github/workflows/test.yml`); `cargo machete` (same job), so each dependency is declared in the PR that first uses it; the guidelines size check, since this PR adds a line to the repository guidelines, which are near their byte budget; a perf verdict (repository guidelines, Performance), since this PR creates `rust/param` and declares it perf-sensitive: no load path calls the crate yet, so it states that nothing is measured and why |
| m0b | Lexer, parser, lowering, printer; starts from `docs/architecture/parametric-objects/examples/tools/lower.mjs` as the reference and is gated on M0 deliverable 3 | m0b to m0e: 4,000 to 6,000 lines together | as m0a, plus an oracle manifest keyed on an added file such as `rust/param/src/lower.rs` |
| m0c | Units, type rules, error model | | as m0b |
| m0d | Math library; waits for the deliverable 1 decision and its ADR 0004 record | | as m0b |
| m0e | Conformance runner | | as m0b |
| f | IFCX load probe: an IFCX readiness rule in new sibling modules `scripts/perf/viewer-load-probe-ifcx.mjs` and `load-scoreboard-ifcx.mjs` (both named files are near the 400-line limit, not allowlisted); a plan JSON naming fixtures (the largest `ifc5/*.ifcx` in `tests/models/manifest.json` (`Tekla_House_TeklaHouse.ifcx`) and `IFC_Hero_Model_IFC_Hero_Model.ifcx`) and restricting lanes to `browser-cold` and its settled variant; ledger entry | 300 to 450 lines | `pnpm check:module-size`; an A/A run on main proving the IFCX lane's noise floor; verdict in `scripts/perf/README.md` (repository guidelines, Performance) |
| a | One async finalize in a new `packages/ifcx/src/finalize.ts`, shared by `parseIfcx`, `parseFederatedIfcx` and `addIfcxOverlay`; `return await` in the overlay path. The only behavioural change is the `return await` contract, pinned by the overlay rollback test in `georeference.test.ts` | 250 to 350 lines | `pnpm check:module-size` and `pnpm lint:module-size-baseline` to lower `index.ts`'s row; oracle manifest keyed on `packages/ifcx/src/finalize.ts`, mutation removing the `await`, test `packages/ifcx/src/georeference.test.ts`; probe numbers before and after the change; changeset decision recorded (no `models.size` gate: this is a `packages/ifcx` refactor) |
| b0 | `rust/param` slice: definition subset, `extrude` lowering, `inputsHash`, `sourceHash`, `outputDigest`, derived record; a bake writer (test harness) that produces `param-slice.ifcx` from `rust/param` output; x86_64, arm64 and wasm32 determinism pins for its geometry | ~1,400 lines | `module_size_ratchet` and `function_length_ratchet` (`rust/processing/tests/`); bound tests for the `use` and `inherits` walks ([ADR 0017](adr/0017-resource-limits.md)), since `pnpm check:refwalk-guards` does not scan `rust/param` and matches only `decode_by_id`, `resolve_ref` and `resolve_ref_list`; committed pins compared as the repository guidelines (Geometry & WASM) require; perf verdict (repository guidelines, Performance) |
| b | `rust/param` exported through `@ifc-lite/wasm` | ~600 lines | `pnpm test:wasm-contract` extended to call the new `rust/param` export, run after `scripts/build-wasm.sh`; committed `packages/wasm/pkg/ifc-lite.d.ts` ("Verify committed wasm types are in sync" in the `build` job); wasm bundle-size delta; `.github/workflows/determinism.yml` dispatched on this PR (it runs weekly); `node scripts/retained-notices.mjs --refresh --cargo-only` if a registry crate joins the wasm closure (`--check` runs in the `node-guards` job); `CRATES` entry moved ahead of `ifc-lite-wasm`; perf verdict; changeset |
| c | `Evaluator` interface in `packages/ifcx`, not yet exported from `index.ts` and reached through an internal options type, not `IfcxParseOptions`; `src/param/inputs-hash.ts` on the TypeScript canonicaliser, stale check, masking of re-evaluated occurrences' baked references before `extractImportedScene` | ~800 lines | test script widened from `tsx --test src/*.test.ts` to cover `src/param/`; shared hash vectors; `pnpm check:test-wiring`; `pnpm check:api-surface`; oracle manifest under `tests/evidence/` for `src/param/`; changeset |
| d | `packages/param-runtime`: worker client and `src/ifcx-evaluator.ts`; `packages/ifcx` exports `Evaluator` in this PR, with its first consumer, and adds the `evaluator` option to `IfcxParseOptions` | ~1,200 lines | `pnpm docs:check-readmes`; `pnpm check:test-wiring`; `pnpm check:api-surface` with `scripts/api-surface.json`; `pnpm docs:check-generated`; oracle manifest under `tests/evidence/`; changeset |
| e | Viewer injects the evaluator in ingest; commits `apps/viewer/public/samples/param-slice.ifcx` from b0's bake writer and a layer that changes one value | ~300 lines | tests at `models.size` 1 and N (repository guidelines, Models & federation); `pnpm check:asset-usage`; reviewed counts in `check-single-load-path`; probe numbers before and after the change, and perf verdict; a screenshot |
| h | Recorded decision on exposing `rust/param` through `rust/python` | small | |

The probe lands first so a and e each get a before-and-after number. The IFCX branch emits
neither `geometry.streamComplete` nor `parser.complete`, which `interactiveProbe` waits for
(`scripts/perf/viewer-load-probe.mjs`), hence f's own readiness rule. Of the default lanes
(`DEFAULT_LANES` in `scripts/perf/load-scoreboard-report.mjs`), `native-cold` runs Rust `perf_probe`
and cannot load IFCX (`scripts/perf/load-scoreboard-native.mjs`); the warm lanes read a geometry
cache the IFCX branch may not write (unproven). It measures `loadFile` end to end in the viewer:
main-thread parse and composition plus evaluator worker time, since IFCX bypasses the worker pool
that `scripts/perf/probe.sh` drives.

Before M0.5 starts, a maintainer opens the tracking issue with the `ready` label that these PRs
close (repository guidelines, Work selection) and decides the stacking plan for about 9,000 to
11,000 lines over thirteen PRs.

The example tools under `docs/architecture/parametric-objects/examples/tools/` exceed the repository's file length guidance (`build.mjs`,
`lower.mjs` and `selftest.mjs` are over 400 lines). No gate scans `docs/`, so nothing trips.

## Performance

No number has been measured and none is a commitment. M0.5 measures these cases end to
end, before and after each change, and sets the targets. The 10k-instance cases wait for a generated
fixture from b0.

| Case | What is measured | Target |
|---|---|---|
| Load 10k instances whose stamps match inputs and dependencies | `inputsHash` and dependency checks plus normal IFCX load; display needs no evaluation | set after M0.5 |
| Load the same file with every body stale | Occurrence work per instance and shared meshing per distinct body key, budgeted separately | set after M0.5 |
| Grip drag on one instance (v1.1) | Preview evaluation outside composition, per update; synthetic until grips exist | set after M0.5 |
| Commit after an edit | Layer write plus today's full reload through `addIfcxOverlays` | set after M0.5; M1c adds incremental recompose if missed |
| Type edit affecting 10k instances | Re-evaluation scheduled by param-runtime with visible progress | set after M0.5 |

Equal baked geometry is one node. Uploading it once as GPU instances needs IFCX instancing
in ingest (M1c); `ifcxViewerPayload` converts meshes per occurrence today
(`apps/viewer/src/hooks/ingest/viewerModelIngest.ts`).

## Engineering risks

| Risk | Mitigation |
|---|---|
| No pinned trig library is both pure Rust and permissively licensed with a JS counterpart. Among its transcendental functions, `libm` 0.2.16 rounds only `cbrt` correctly; pxfm has separate FMA and non-FMA paths and only empirical error bounds; the `core-math` crate needs a C compiler. | First M0 task decides by experiment; `param-ts` loads the Rust library as wasm, so one algorithm runs everywhere. |
| Crate dependency weight: the crate would depend on `ifc-lite-geometry` and `ifc-lite-core`, which pull in `jpeg-decoder` (`rust/geometry/Cargo.toml`) and `futures-util` (`rust/core/Cargo.toml`). | Measure in M0.5; slim before the M1d npm and wheel releases. |
| The public geometry API does not cover an op, or differs between wasm32 and native. | M0 wasm32 check, `union` included; uncovered ops move to the release that needs them; revolve tessellated in `rust/param`. |
| Every layer commit reloads the whole model. | Measured in M0; incremental recompose in M1c if needed. |
| The baked-only [export mapping](export-ifc4.md) is a draft, run on one example as IFC4 and IFC4.3. | Expected export and IDS published in M1d; the export bar covers baked-only export. |
| The declarative core cannot express real stairs or curtain walls. | M4 is the test and reports the cases the core cannot express; no Wasm profile is planned ([ADR 0002](adr/0002-declarative-core-and-datums.md)). |
| IFCX alpha keeps changing. | All IFCX keys behind one adapter. |
| Untrusted files exhaust memory or CPU, or trigger fetches. | Intake caps and resource profile ([ADR 0017](adr/0017-resource-limits.md)); resolution from the file bundle and pins, with fetches only by policy ([ADR 0011](adr/0011-versioning-distribution-and-resolution.md)); watchdog cancellation of one geometry job is unbuilt. |
| Baked geometry disagrees with its inputs. | `checkBakedNodes` before analysis and export; hashes show byte consistency only; checking output means local re-evaluation. |
| A second kernel in TS. | Collab `parametric.ts` deleted in M1c. |
