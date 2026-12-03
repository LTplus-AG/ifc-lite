# ifcx-param review rounds

## Charter

The plan, spec sketch and ADRs improve in rounds.

1. Independent reviewers each read the documents through one lens and file findings as
   blocker, major or minor, each with evidence and a proposed fix.
2. The director rules on every finding: accept, reject or defer, with a reason for the last
   two.
3. Editors apply the accepted rulings. A ruling that changes or adds a decision sets that
   ADR to `proposed` until the owner reviews it.
4. The next round uses fresh reviewers who have not seen earlier findings.
5. The process closes when a round yields no blocker and no major finding.

Owner instructions override any ruling.

## Round 1 (2026-12-04)

Review was by document reading and code reading of this repository and public
buildingSMART sources. Nothing was executed: no builds, tests or benchmarks. During editing,
one fact (the ETIM MC entry count in bSDD) was checked against the public bSDD API.

### Lenses

| Lens | Blocker | Major | Minor |
|---|---|---|---|
| Language and spec design | 3 | 9 | 2 |
| Practitioner (content author, BIM manager) | 5 | 6 | 2 |
| Security, supply chain, licensing | 3 | 5 | 4 |
| Geometry kernel and object modelling | 4 | 8 | 3 |
| Architecture (ifc-lite modules and seams) | 3 | 9 | 4 |
| Standards (buildingSMART, openBIM) | 2 | 8 | 4 |
| **Total** | **20** | **45** | **19** |

### Main findings

| Finding | Ruling | Applied in |
|---|---|---|
| `ifcx::` prefix implies bSI ownership; open-ended value keys fail the bSI validator | Accept: `ifclite::param::` prefix, generated schema per definition key | [0002](adr/0002-ifcx-extension-namespace.md), [0009](adr/0009-types-instances-and-variant-tables.md) |
| Values stored as unit strings; literals and expressions indistinguishable | Accept: plain SI values in IFCX; typed literals and AST nodes as stored form | [0004](adr/0004-expression-language.md), [0005](adr/0005-units-in-type-system.md), spec sketch |
| No error model, integer semantics, literal rounding, trig or string rules | Accept: strict error value, 53-bit integers, exact-rational literals, pinned libm, NFC strings | [0004](adr/0004-expression-language.md), [0005](adr/0005-units-in-type-system.md), [0006](adr/0006-numeric-determinism.md) |
| No nested definitions or swappable components | Accept: `use` op, typed slots, `shared` | [0019](adr/0019-nested-definitions-and-slots.md) |
| `repeat` makes geometry, not elements | Accept: `element` op | [0020](adr/0020-child-elements.md) |
| No materials | Accept: material slots, layer and profile sets, per-layer sweeps | [0021](adr/0021-materials-and-layer-sets.md), [0015](adr/0015-ifc4-export.md) |
| 2D is a section cut only | Accept: authored 2D ops per view, IFC representation identifiers | [0022](adr/0022-2d-symbols-and-representations.md) |
| Authors must write every coordinate as a formula | Accept: datums, no solver | [0023](adr/0023-datums-authoring-without-solver.md), [0003](adr/0003-declarative-core-no-solver.md) |
| No transforms, mirror or geometric types | Accept: rigid frames, mirror with handedness, point/vector/frame/path | [0025](adr/0025-geometric-types-and-transforms.md) |
| No visibility conditions | Accept: `when` on every op, `switch` | [0007](adr/0007-geometry-ops-emit-procedural-tier.md) |
| Parameter name is the storage key; no labels or UI | Accept: stable ids, localised labels, bSDD URIs, `ui` block | [0024](adr/0024-parameter-identity-labels-ui.md) |
| One `sourceHash` cannot serve readers without an evaluator; baked key is hashed | Accept: `inputsHash`, `sourceHash`, `outputDigest`; derived key class kept by bake | [0008](adr/0008-always-baked-geometry.md), [plan](plan.md#modules) |
| Stale state is UX only and lost on export | Accept: stale state as data, federated type-edit case | [0008](adr/0008-always-baked-geometry.md), [0015](adr/0015-ifc4-export.md) |
| Hosting invents a parallel opening relation | Accept: hello-wall nesting, writer re-cuts the host | [0010](adr/0010-context-through-declared-inputs.md), [0011](adr/0011-object-interface-anchors-ports-voids.md), [plan](plan.md#hosted-openings-and-who-cuts-the-host) |
| Unbounded strings, lists, tables, AST depth, booleans | Accept: normative resource profile | [0026](adr/0026-resource-limits.md) |
| Fetch-by-URI unspecified; no v1 trust model | Accept: offline-first by digest, publisher policy, baked-only default in server/CI | [0027](adr/0027-definition-resolution-and-trust.md) |
| CC-BY output attribution; output licence undefined | Accept: SPDX plus fixed output grant, legal review | [0028](adr/0028-licence-and-output-grant.md) |
| M1 depends on an unproven STEP-free entry | Accept: M0.5 slice and spike, M1 split into M1a and M1b, entry scoped as three pieces | [plan](plan.md#milestones), [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) |
| One hook after `composeIfcx` misses federation and overlays | Accept: one seam in a shared finalize step | [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md), [plan](plan.md#modules) |
| `packages/ifcx` would pull in the full wasm | Accept: injected `Evaluator` interface | [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) |
| Bindings and scheduling in the IFCX adapter; no perf budget | Accept: param-runtime module, 10k-instance budget | [0029](adr/0029-runtime-ownership-and-performance.md), [plan](plan.md#performance-budget) |
| Collab has a second TS mesher | Accept: replaced by `rust/param`, deleted | [plan](plan.md#modules) |
| Joins outside evaluation; wall-join module refuses IFC5 | Accept: joins as context, IFCX-native join seam in M3 | [0010](adr/0010-context-through-declared-inputs.md), [plan](plan.md#joins) |
| No host for IFC4 export | Accept: new module in `packages/create` on `IfcCreator`, M1b | [0015](adr/0015-ifc4-export.md), [plan](plan.md#modules) |
| `Pset_` prefix reserved; generic type; missing relations | Accept: `IfcxParam_Values`, `IfcRelAssociatesLibrary`, specific types, IFC4.3 | [0015](adr/0015-ifc4-export.md) |
| Second implementation covers expressions only | Accept: param-ts covers records; record-level bit-exact, meshes within tolerance | [0016](adr/0016-conformance-and-second-implementation.md) |
| No honest path from host tools | Accept in part: open host exchange contract | [0018](adr/0018-importers.md) |
| Catalog data in the definition digest | Accept: separate data packages, row migrations | [0013](adr/0013-versioning-and-distribution.md), [0009](adr/0009-types-instances-and-variant-tables.md) |
| Security yanks keep evaluating; MCP can publish | Accept: yank reasons, human confirmation | [0013](adr/0013-versioning-and-distribution.md), [0017](adr/0017-authoring-surfaces.md) |
| Unsourced or unlabelled positions; references to material that is not public | Accept: positions labelled, open PRs marked unmerged, references removed | [0002](adr/0002-ifcx-extension-namespace.md), [0007](adr/0007-geometry-ops-emit-procedural-tier.md), [research 05](research/05-ifcx-ifc-parametrics.md) |
| Worked example incoherent | Accept: rewritten | spec sketch |

### Rejected

- **A writer that produces RFA or GDL files** (practitioner 5, second half). Proprietary
  formats are never written or parsed. Native objects are created only through host public
  APIs by host add-ins that live outside this repository.
- **Pull signing into v1** (security 3, one option). The owner's decision to ship signing in
  v1.1 stands. v1 states its trust model instead ([0027](adr/0027-definition-resolution-and-trust.md)).

### Deferred

- **bSI Room, sponsor and IPR route; spec text licence** (standards 10, second half). An
  owner question, listed as Q1 in the [plan](plan.md#open-questions-for-the-owner).
- **A second implementation at mesh level** (geometry 12, in part). Record-level conformance
  is the v1 answer ([0016](adr/0016-conformance-and-second-implementation.md)).
