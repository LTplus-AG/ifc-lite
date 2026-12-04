# ifcx-param in ifc-lite: implementation plan

Status: draft, December 2026. This plan covers ifc-lite only and binds no other
implementation. The standard is described in the [proposal](proposal.md), the
[spec sketch](spec-sketch.md) and [ADRs 0001 to 0018](adr/README.md); ifc-lite decisions are
in [adr/implementation/](adr/README.md#implementation-decisions-ifc-lite). Nothing here has been built. Every file and
line reference below was re-read in this repository for this plan; "proposed" marks a file
that does not exist yet.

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
| `packages/ifcx` (adapter) | `Evaluator` interface in parse options; key mapping | `ifclite::param::*` keys, `inputs-hash.ts`, baked-node verifier | extends existing |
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

**Hashing in two languages.** `rust/param` is the source of truth for every ifcx-param hash,
with one exception: readers without an evaluator need `inputsHash` and the baked-node
verifier in TypeScript (`packages/ifcx`), so those two hashes are also computed there. No RFC
8785 canonicaliser exists in either language today (`packages/ifcx/src/canonical.ts` does NFC
plus blake3), so M0 adds one in Rust and one in TypeScript, both gated on one shared vector
file. This exception sits against the Rust-first rule in AGENTS.md:6.

## Seams and code paths

### Geometry through the public API

`rust/param` calls what `rust/geometry` already exports, in metres and `nalgebra` types:

| Op | Call | Where | Failure |
|---|---|---|---|
| `extrude`, `block` | `extrude_profile(&Profile2D, depth, Option<Matrix4<f64>>) -> Result<Mesh>` | `rust/geometry/src/extrusion.rs:19`, re-exported at `lib.rs:243` | `Err` |
| `difference` | `ClippingProcessor::subtract_operand` (plain weld, boolean-operand path) | `csg/mod.rs:303` | `GroupCut::Rejected` (`csg/group_cut.rs:21-39`) |
| clip planes | `ClippingProcessor::clip_mesh(&Mesh, &Plane) -> Result<Mesh>` | `csg/mod.rs:438` | `Err` |
| `union` | `kernel::mesh_bridge::union` | `kernel/mesh_bridge.rs:279` | budget trip, see below |
| `revolve` | none; `rust/param` tessellates it under the segment-count rules | proposed | |

`subtract_mesh` (`csg/mod.rs:295`) applies the opening weld the void router needs; it serves
host openings from M2 and is not used for `difference`. `GroupCut::Cut` and `Retessellated`
count as success. `subtract_operand` reports a budget trip as `Rejected(BudgetTripped)`
(`csg/mod.rs:352`), which leaves the instance pending ([ADR 0017](adr/0017-resource-limits.md));
any other `Rejected` is an evaluation failure. The kernel-level `subtract` and
`union` return an empty `Mesh` when the kernel budget trips (`kernel/mesh_bridge.rs:162-169`,
`:303-305`), which a caller cannot tell from an engulfed host or an empty result;
`kernel::budget::tripped()` is public (`kernel/budget.rs:353`). Resolving that ambiguity for
`union` is an M0 item. `Profile2D` is public (`lib.rs:276`), but the
`profile` module is `pub(crate)` (`lib.rs:164`), so `create_rectangle` and `create_circle`
(`profile.rs:243`, `:252`) are not reachable; `rust/param` builds profiles itself. Mesh
positions are `f32` (`mesh.rs:73`). None of these calls is exported through
`rust/wasm-bindings`. The program constructors stay crate-private (`program/mod.rs:6-12`).
There is no STEP fallback: the STEP re-mesh path refuses IFCX stores
(`apps/viewer/src/lib/remesh/remesh-service.ts:296`).

An unpublished probe crate outside the workspace called `extrude_profile`, `subtract_mesh`,
kernel `subtract` and `clip_mesh` during review. Ran natively: `cargo test` passed. Compiled
only for wasm32: `cargo check --target wasm32-unknown-unknown` was clean. Not run:
`subtract_operand`, `union`, revolve, and anything on wasm32.

### Evaluator interface and worker client

`@ifc-lite/ifcx` depends only on `@ifc-lite/data`, `@ifc-lite/mutations`,
`@ifc-lite/pointcloud` and `@noble/hashes` (`packages/ifcx/package.json`), and meshes through
a small generated kernel (`packages/ifcx/src/imported-kernel.ts:5`). It must not pull in the
full `@ifc-lite/wasm`. So `packages/ifcx` declares an async `Evaluator` interface in its
parse options. The implementing module is `packages/param-runtime/src/ifcx-evaluator.ts`
(proposed), which depends on `@ifc-lite/ifcx` types and wraps the worker client. Loaders
(viewer ingest, CLI) inject it. With none injected, a reader shows baked geometry and
compares `inputsHash`, computed by `packages/ifcx/src/param/inputs-hash.ts` (proposed).
These loaders inject none: `packages/mcp/src/loader.ts:98`,
`packages/clash/src/adapters/ifcx.ts:88`, `apps/viewer/src/lib/collab/room-reconstruct.ts:141`.

The geometry worker pool does not fit: it serves one streaming STEP load
(`packages/geometry/src/geometry-parallel.ts:6-25`). IFCX parses on the main thread through a
dynamic import of `@ifc-lite/ifcx` (`apps/viewer/src/hooks/ingest/viewerModelIngest.ts:121-130`).
The client follows `RemeshClient` (`packages/geometry/src/remesh/remesh-client.ts:6-12`): one
long-lived worker, answers in request order, a deadline that kills the worker because a wasm
call cannot be interrupted. Files `evaluator-client.ts`, `evaluator-protocol.ts`,
`evaluator.worker.ts` and `evaluator-core.ts` under `packages/param-runtime/src/evaluator/`
mirror the four `remesh-*` files in `packages/geometry/src/remesh/`. Requests carry
definition bytes by digest, resolved values and context, and the bake profile; results carry
meshes as typed arrays, the derived record and diagnostics.

### One evaluation seam in a shared finalize step

`parseIfcx` (`packages/ifcx/src/index.ts:137`) composes with `composeIfcx` (`:164`) and
repeats the extraction phases inline (`:168-195`, scene at `:181`). `parseFederatedIfcx`
(`:460`) and `addIfcxOverlay` (`:629`) compose with `composeFederated` (`:511`, `:667`) and
end in the synchronous `finalizeFederatedResult` (`:537`, scene at `:564`). M0.5 extracts
one async finalize that all three call and puts the seam there: after composition, before
`extractImportedScene`. Evaluated meshes are appended as `MeshData`, not re-encoded as
`usd::usdgeom::mesh` nodes. For a re-evaluated occurrence the finalize step masks the
occurrence's reference to its stale baked node in the extraction view, so
`rust/imported-geometry/src/graph.rs:263` does not extract it a second time; it never
removes the baked node, which other occurrences may share. An evaluator failure degrades to
the stored body plus a diagnostic. `addIfcxOverlay` keeps its rollback (`:689-690`) for
composition errors; its finalize call becomes `return await` (`:682`) so an async rejection
reaches that `catch`. `index.ts` is at its 693-line budget
(`scripts/module-size-allowlist.txt:207`).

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
(`packages/ifcx/src/bake.ts:28`) strips `ifclite::derived`, which `ifclite::param::derived`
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
`ifc-creator-relationships.ts:72`, `IfcRelFillsElement`. It writes bodies only as
`IfcExtrudedAreaSolid` (`:481`, `:2395`); it has no triangulated body writer, no type
products, `IfcRepresentationMap`, `IfcMappedItem`, `IfcRelDefinesByType`, library references,
classification references, `IfcMaterialLayerSetUsage` or `IfcMaterialProfileSet`.
`Placement3D` cannot express a mirrored transform (`packages/create/src/types.ts:23-27`) and
`GuidSource` takes no arguments (`types.ts:619`), so it cannot mint keyed GlobalIds.
`ifc-creator.ts` is at its 2804-line budget (`scripts/module-size-allowlist.txt:160`), so
additions go in sibling `ctx.emit` modules. `@ifc-lite/create` depends on `@ifc-lite/export`
(`packages/create/package.json:25`), so the adapter cannot live in `packages/export`.

### Collab and merge

Parameter values are ordinary attributes in the per-entity `attributes` map
(`packages/collab/src/doc/schema.ts:61`). Concurrent edits to different parameters merge;
the same parameter is last-writer-wins. A merge that changes a node's inputs drops its
derived record and marks it stale; the rule lands beside the skip of `ifclite::derived`
(`packages/merge/src/component-state.ts:257`). Publish scopes come from the last key segment
(`packages/cli/src/commands/layer-publish.ts:92-95`), so a rebake asks for
`model.mutate:derived` and `model.mutate:mesh`; a writer allowed to edit a node's parameters
holds those two scopes for that node and its baked children. The Y.Doc holds geometry
references only (`packages/collab/src/doc/geometry.ts:4-10`). The IFCX seed copies every
attribute except the tombstone (`packages/collab/src/snapshot/from-ifcx.ts:149-166`), so
stripping mesh payloads from the seed is an M1c work item. `packages/collab/src/geometry/parametric.ts`
and `determinism.ts` are a second TS mesher, public through
`packages/collab/src/geometry/index.ts:8-9`; M1c deletes both and the `'parametric'` member
of `GeometryType` (`packages/collab/src/doc/geometry.ts:16`), with a changeset and an
update of `scripts/api-surface.json` (AGENTS.md:110).

### Type nodes and properties in ifc-lite

ifc-lite resolves only architectural classes as types (`packages/data/src/types.ts`), so the
basin and elbow type nodes in `catalog-products.ifcx` parse as occurrences. Type-node
geometry is suppressed only for STEP-derived types. The property extractor skips every
`ifclite::` key (`packages/ifcx/src/property-extractor.ts:165`). All three are M1a work items.

### Hosts, joins and diagnostics (v1.1, v1.2)

hello-wall (`apps/viewer/public/samples/hello-wall.ifcx`) stores the wall already cut, and
invisible frames are not eligible for meshing (`rust/imported-geometry/src/graph.rs:251-263`),
so ifc-lite subtracts nothing at load. M2 adds `BodyBase`/`Body` cutting as in
[ADR 0009](adr/0009-object-interface-anchors-ports-voids.md). The wall-join module writes
STEP and refuses IFC5 (`apps/viewer/src/store/slices/mutation-wall-joins.ts:42`), so M3 adds
an IFCX-native join seam. The Rust layer slicer (`material_layer_index.rs` in
`rust/geometry`) refuses layers with offsets or taper, which M3 layer sets need.
`rust/param` diagnostics go to the load diagnostics and the
property panel.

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
   lists. Align envelope kinds with the ISO 16757 space types (names unverified).
1. **Reference math library.** Choose by experiment between a pure-Rust crate
   pinned by exact version and reviewed on its non-FMA path (pxfm 0.1.30 is the candidate; it
   is not in `Cargo.lock`) and a hand port of `sin`, `cos`, `tan` and `atan2`. Ship it as
   Rust source and as a small wasm module that `param-ts` loads. Record the choice in
   [ADR 0004](adr/0004-numeric-determinism.md). The only `libm` in the lock is 0.2.16; the
   repository's wasm32 and native mesh manifests already differ by libm trig in normals
   (`docs/architecture/mesh-determinism.md:119-133`).
2. **Wire schemas.** Versioned schemas for definition and data package documents, both
   identified by `id` and `version`, with `form: source | canonical`, required and optional
   keys, unknown fields, and which fields take expressions. A standalone core schema for
   the fixed carrier keys and the exact generated-schema projection.
3. **Text grammar and lowering.** Lexing, escapes, precedence, member paths, lists,
   records, lambdas, and the [lowering rules](spec-sketch.md#lowering) already decided:
   literals to `lit` with SI double and dimension, minus folded into literals, enum members
   to typed `lit`, names to `ref`, unit names reserved.
4. **Type and numeric annex.** Operator signatures, branch unification, integer overflow,
   floor division, signed zero, the `deg` constant, `pow` multiplication order, and the
   full unit table with catalog units and a compound-unit grammar (`kg/m3`, `W/(m2.K)`);
   temperature differences only.
5. **Builtin catalogue.** Overloads, `lookup` (role `lookup` columns only; key order, ties,
   misses), the `format` pattern grammar with round-half-even on the exact decimal,
   `roundTo`, `approx`, `isSet`, empty `sum`, golden boundary vectors.
6. **Value resolution table.** Own versus inherited scope, multi-inheritance conflicts,
   optional inputs and `null` cells, precedence of defaults, rows, slot values and
   overrides, no-row and ambiguous-row behaviour, migration order, with error codes and a
   fixture bundle. Flex cases run without carrier row validation.
7. **Evaluation order and diagnostics.** One typed DAG across derived values, ops and
   bindings; stable error codes and field paths; no partial writes.
8. **Op catalogue.** Every v1.0 op with fields, defaults, id rules, `when`, `switch`, the
   success and failure variants of each geometry call, and revolve orientation and segment
   counts.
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
14. **Kernel `union` budget trip.** Make a tripped `union` distinguishable from an empty
    result, so the param path can leave the instance pending.

M1b adds tables, packages, ports and the baked-only port validation contract. M1d adds the
baked-only export rules (type attributes, placements, identifiers, representation maps) and a
check of the IFC4 export against the EN 17549-2 subset.
M2 adds host cut fixtures, 2D, datums and view cuts; M3 paths, joins and `profileSet`; M4
generative identity.

## Milestones

Sizes S, M, L, XL. Calendar and staffing are [owner question 6](proposal.md#questions-for-the-owner).
Every milestone ends with conformance cases, an example file and an ifc-lite demo.

### Export acceptance bar

One bar serves the M1d exit and the export outcome in the proposal. A definition meets it
when, at every catalog row and every flex case:

1. its IFC4 and IFC4.3 exports pass the buildingSMART validation service with no errors;
2. they open with no manual fixes in three named tools, at least one of them Revit or
   Archicad, showing the specific type, geometry, `IfcxParam_Values`, catalog fields,
   classification and library reference;
3. two exports of the same model give identical GlobalIds;
4. 1 to 3 hold both with an evaluator and from baked data alone.

| M | Release | Scope | Exit criteria | Size | Main cost |
|---|---|---|---|---|---|
| M0 | v1.0 | The [M0 deliverables](#m0-specification-deliverables), starting with the ISO 16757 comparison; PR m0 creating `rust/param` for expressions, units and errors with the reference math library; conformance runner. Risk reducers: commit cost through `addIfcxOverlays` on an existing IFCX stack; a wasm32 check of `extrude_profile`, `subtract_operand`, `clip_mesh`, `union` and a prototype revolve against native; a TS test that two payloads at one body key get different baked paths. An IfcOpenShell reviewer invited after owner clearance. | ISO 16757 comparison reported. Math library chosen and recorded, licence checked. Crate on crates.io with an API snapshot. Rust passes the expression, unit, error and expression-limit suite. Grammar round-trips every v1.0 example. The wasm32 report says which ops the API serves; uncovered ops move to the release that needs them. Degraded-boolean policy decided. Commit cost recorded. | L | Language breadth; math library |
| M0.5 | v1.0 | Vertical slice: one extrude definition, two length inputs, no tables, delivered as the [PR list](#m05-pull-requests). Informal engagement with the IFC5 group. | Every PR passes its gates. Determinism pins on x86_64, arm64 and wasm32 from b0. IFCX load probe numbers, base against branch. Targets set from them. | M | wasm surface, worker, finalize refactor |
| M1a | v1.0 | Core: definitions, typed and optional values, core and generated schemas, `use`, `element`, materials, `when`/`switch`, geometric types, parameter ids, `ui`, classification, hashes and stamp dependencies, baked bodies, stale handling, `checkBakedNodes`, resolution and trust, resource profile with kernel weights. Revolve tessellation. ifc-lite: MEP type classes as types, type-node geometry suppressed, parameter values as properties. | A definition without tables renders as instances via `loadFile` at `models.size` 1 and N. Stale detection by `inputsHash` without an evaluator. Rust passes the record suite for M1a scope. Every M1a semantic limit has a case. `catalog-products.ifcx` read baked-only: `DefinesByType` for its MEP types, verifier passes, zero reference validator errors. Nothing here needs M1b. | XL + L | Breadth of the core and the record suite |
| M1b | v1.0 | Catalog: tables and data packages, `lookup`, package identity checks, ports with codes, baked-only port validation contract, `Clearance` envelopes, catalog roles, `frameConvention` lint, package splitting. Three ETIM MC reference definitions (owner question 3). ETIM MC importer (exchange format unverified). Batch CLI that writes rows and bakes types. Draft host exchange contract schema. Legal review of the output grant before the first published definitions. | `catalog-products.ifcx` evaluates and its stamps match. A package change (article, GTIN, status) repins type nodes and changes no definition pin and no `sourceHash`. The basin and its package render in the viewer. Three ETIM MC definitions pass their flex cases; the importer and the batch CLI produce them from MC data. Contract draft published. | L | Table semantics, ETIM mapping, importer |
| M1c | v1.0 | Runtime and collab: binding graph, cache, CRDT merge and scope rules, seed without mesh payloads, deletion of collab `parametric.ts` and `determinism.ts`, IFCX instancing in ingest, incremental recompose if commit cost misses. | A parameter edit merges across two peers. Equal baked nodes upload once. Commit cost meets the M0.5 target. | L | Recompose and instancing |
| M1d | v1.0 | Baked-only export rules written first; IFC4 and IFC4.3 export in sibling modules beside `IfcCreator`, checked against the EN 17549-2 subset; viewer flex panel; npm package and wheel. **v1.0 is announced at this exit.** | The [export acceptance bar](#export-acceptance-bar) holds for the v1.0 reference definitions (basin, elbow, three ETIM MC classes). Outcomes 3 and 4 measured for the first time. | L | `IfcCreator` gaps |
| M2 | v1.1 | Hosted openings: parent hosting, `BodyBase`/`Body` cutting, cut pending, datums, voids, keyed `repeat` producing children, authored 2D, grips. Ports a named set of door, window and casework families to test datums. | A door in a plain IFCX wall cuts it, re-cuts on move and thickness change, and exports uncut with openings. Plan symbol from authored 2D. Datum report. | XL | Mesh-operand booleans, re-cut writer |
| M3 | v1.2 | Paths, `sweepLayers`, profile sets, join records, IFCX-native join seam. | Wall and railing along a polyline; L joins resolve in evaluation; `sourceHash` changes when a neighbour does. | L | Sweeps, clips, joins |
| M4 | v1.3 | `repeat` over `element`, `range`/`map` at scale; curtain wall, stair, stud frame. Wasm v2 decision. | Data on a generated panel survives a count change. `param-ts` at record-level parity over the whole suite. Wasm v2 threat model written. | L | Identity rules; second evaluator |
| M5 | after v1.0, each item with the release that needs it | Static index, yanks, upgrade tool with migrations, signing and authenticated revocation, IFC2x3 export, node graph round trip, MCP tools with publish confirmation, table editor, final host exchange contract, IFC type recovery. | A definition published, pinned, upgraded and migrated across two versions. A host exchange document loads as a definition with baked types. IFC2x3 export opens in a third-party viewer with stated losses. | XL | Index, migrations, importers |
| M6 | after the gate | Proposal to buildingSMART: spec, suite, implementations, key rename migration. | The [evidence gate](proposal.md#evidence-gate) is met. | M | Process and review |

## Publishing the crate

`ifc-lite-wasm` is published to crates.io (`scripts/lib/crates-io.mjs:61`), and a published
crate's dependencies must already exist there; the landxml release failed on exactly this
(`crates-io.mjs:49-51`). So the M0 PR that creates `rust/param` (PR m0 below) adds it to the
workspace `members`, adds it to `CRATES` ahead of `ifc-lite-wasm`, adds an API surface
snapshot (`pnpm check:rust-api-surface`) and the `rust/param` perf-sensitive line in
AGENTS.md. The owner first-publishes it by hand. All of this lands before PR b makes
`rust/wasm-bindings` depend on it.

## M0.5 pull requests

In this order. Gate names are the repository's own checks (`package.json`, AGENTS.md). PR m0
lands in M0; b0 extends it.

| # | PR | Size | Gates |
|---|---|---|---|
| m0 | Create `rust/param` (expressions, units, errors, math library); publish steps above | M0 | workspace `members`; `CRATES` order; `pnpm check:rust-api-surface`; `cargo clippy --workspace --all-targets -- -D warnings` (`.github/workflows/test.yml:3362`); `scripts/check-agents-md-size.mjs` (AGENTS.md is 43,439 of 43,497 bytes, so the line replaces text or carries a justified `--allow-raise`) |
| f | IFCX load probe: extend `scripts/perf/viewer-load-probe.mjs` and `scripts/perf/load-scoreboard.mjs` to take `.ifcx` fixtures from `tests/models/manifest.json`; ledger entry | ~300 lines | probe base against branch (AGENTS.md:85); verdict in `scripts/perf/README.md` (AGENTS.md:88) |
| a | One async finalize shared by `parseIfcx`, `parseFederatedIfcx` and `addIfcxOverlay`; `return await` in the overlay path | ~300 lines | `pnpm check:module-size` (`index.ts` at budget); probe base against branch; changeset decision recorded (no `models.size` gate: this is a `packages/ifcx` refactor) |
| b0 | `rust/param` slice: definition subset, `extrude` lowering, `inputsHash`, `sourceHash`, `outputDigest`, derived record; a bake writer (test harness) that produces `param-slice.ifcx` from `rust/param` output; x86_64, arm64 and wasm32 determinism pins for its geometry | ~1,400 lines | `module_size_ratchet` and `function_length_ratchet` (`rust/processing/tests/`); bound tests for the `use` and `inherits` walks ([ADR 0017](adr/0017-resource-limits.md)), since `pnpm check:refwalk-guards` matches only `decode_by_id` and `resolve_ref`; committed pins compared as AGENTS.md:79 requires; perf verdict (AGENTS.md:83) |
| b | `rust/param` exported through `@ifc-lite/wasm` | ~600 lines | `pnpm test:wasm-contract`; committed `packages/wasm/pkg/ifc-lite.d.ts` ("Verify committed wasm types are in sync", `test.yml:1050`); wasm bundle-size delta; `.github/workflows/determinism.yml` dispatched on this PR (it runs weekly, `determinism.yml:29-34`); perf verdict; changeset |
| c | `Evaluator` interface in `packages/ifcx`, `src/param/inputs-hash.ts` on the TypeScript canonicaliser, stale check, masking of re-evaluated occurrences' baked references before `extractImportedScene` | ~800 lines | test script widened from `tsx --test src/*.test.ts` to cover `src/param/`; shared hash vectors; `pnpm check:test-wiring`; `pnpm check:api-surface`; `scripts/check-test-revert-oracle.mjs` with a `--mutation` patch for `src/param/`; changeset |
| d | `packages/param-runtime`: worker client and `src/ifcx-evaluator.ts` | ~1,200 lines | `pnpm docs:check-readmes`; `pnpm check:test-wiring`; `pnpm check:api-surface` with `scripts/api-surface.json`; `pnpm docs:check-generated`; `scripts/check-test-revert-oracle.mjs` with a `--mutation` patch; changeset |
| e | Viewer injects the evaluator in ingest; commits `apps/viewer/public/samples/param-slice.ifcx` from b0's bake writer and a layer that changes one value | ~300 lines | tests at `models.size` 1 and N (AGENTS.md:67); `pnpm check:asset-usage`; reviewed counts in `check-single-load-path`; probe base against branch and perf verdict; a screenshot |
| h | Recorded decision on exposing `rust/param` through `rust/python` | small | |

The probe lands first so a and e each get a base-against-branch number. It measures
`loadFile` end to end in the viewer: main-thread parse and composition plus evaluator worker
time, since IFCX bypasses the worker pool that `scripts/perf/probe.sh` drives.

Owner actions before M0.5 starts: open the tracking issue with the `ready` label that these
PRs close (AGENTS.md:18-22), and decide the stacking plan for about 4,900 lines over nine PRs.

The example tools under `examples/tools/` exceed the repository's file length guidance
(`build.mjs` and `lib.mjs` are over 400 lines). No gate scans `docs/`, so nothing trips.

## Performance

No number has been measured and none is a commitment. M0.5 measures these cases end to
end, base against branch, and sets the targets.

| Case | What is measured | Target |
|---|---|---|
| Load 10k instances whose stamps match inputs and dependencies | `inputsHash` and dependency checks plus normal IFCX load; display needs no evaluation | set after M0.5 |
| Load the same file with every body stale | Occurrence work per instance and shared meshing per distinct body key, budgeted separately | set after M0.5 |
| Grip drag on one instance (v1.1) | Preview evaluation outside composition, per update; synthetic until grips exist | set after M0.5 |
| Commit after an edit | Layer write plus today's full reload through `addIfcxOverlays` | set after M0.5; M1c adds incremental recompose if missed |
| Type edit affecting 10k instances | Re-evaluation scheduled by param-runtime with visible progress | set after M0.5 |

Equal baked geometry is one node. Uploading it once as GPU instances needs IFCX instancing
in ingest (M1c); `ifcxViewerPayload` converts meshes per occurrence today
(`apps/viewer/src/hooks/ingest/viewerModelIngest.ts:139-160`).

## Engineering risks

| Risk | Mitigation |
|---|---|
| No pinned trig library is both pure Rust and permissively licensed with a JS counterpart. `libm` 0.2.16 rounds only `cbrt` correctly; pxfm has separate FMA and non-FMA paths and only empirical error bounds; the `core-math` crate needs a C compiler. | First M0 task decides by experiment; `param-ts` loads the Rust library as wasm, so one algorithm runs everywhere. |
| Crate dependency weight: the crate would depend on `ifc-lite-geometry` and `ifc-lite-core`, which pull in `jpeg-decoder` (`rust/geometry/Cargo.toml:118`) and `futures-util` (`rust/core/Cargo.toml:25`). | Measure in M0.5; slim before the M1d npm and wheel releases. |
| The public geometry API does not cover an op, or differs between wasm32 and native. | M0 wasm32 check, `union` included; uncovered ops move to the release that needs them; revolve tessellated in `rust/param`. |
| A kernel `union` budget trip looks like an empty result. | M0 item 14; a trip leaves the instance pending. |
| Every layer commit reloads the whole model. | Measured in M0; incremental recompose in M1c if needed. |
| Baked-only export lacks rules for types, placements, identifiers and maps. | Written first in M1d; the export bar covers baked-only export. |
| The declarative core cannot express real stairs or curtain walls. | M4 is the test; Wasm profile designed, shipped only if needed. |
| IFCX alpha keeps changing. | All IFCX keys behind one adapter. |
| Untrusted files exhaust memory or CPU, or trigger fetches. | Intake caps and resource profile ([ADR 0017](adr/0017-resource-limits.md)); resolution from the file bundle and pins, with fetches only by policy ([ADR 0011](adr/0011-versioning-distribution-and-resolution.md)); watchdog cancellation of one geometry job is unbuilt. |
| Baked geometry disagrees with its inputs. | `checkBakedNodes` before analysis and export; hashes show byte consistency only; checking output means local re-evaluation. |
| A second kernel in TS. | Collab `parametric.ts` deleted in M1c. |
