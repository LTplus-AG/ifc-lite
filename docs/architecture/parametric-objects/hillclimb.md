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

### Finding ids

Round 1 findings have stable ids `R1-<LENS>-<n>`, where `n` is the finding's number in its
lens file: `LANG` (language), `PRAC` (practitioner), `SEC` (security), `GEO` (geometry),
`ARCH` (architecture), `STD` (standards). Older short references in ADR amendments map
directly: `L4` is R1-LANG-4, `P2` R1-PRAC-2, `S5` R1-SEC-5, `G7` R1-GEO-7, `A6` R1-ARCH-6,
`T1` R1-STD-1. Rulings are numbered R1-1 to R1-30 in the order the director issued them.

### Main findings

| Findings | Summary | Ruling | Applied in |
|---|---|---|---|
| R1-STD-7, R1-STD-1, R1-STD-11 | `ifcx::` prefix implies bSI ownership; open-ended value keys fail the bSI validator; reset-to-type undefined | R1-1, R1-2: `ifclite::param::` prefix, generated schema per definition | [0002](adr/0002-ifcx-extension-namespace.md), [0009](adr/0009-types-instances-and-variant-tables.md) |
| R1-STD-3, R1-LANG-1 | Values stored as unit strings; literals and expressions indistinguishable | R1-3, R1-4: plain SI values in IFCX; typed literals and AST | [0004](adr/0004-expression-language.md), [0005](adr/0005-units-in-type-system.md), spec sketch |
| R1-LANG-2 to R1-LANG-7, R1-LANG-9, R1-LANG-11, R1-LANG-13, R1-PRAC-6, R1-ARCH-16 | No error model, integer semantics, literal rounding, trig, string or step rules; missing functions; libm unnamed | R1-14: strict error value, 53-bit integers, exact-rational literals, pinned libm, NFC strings, added functions | [0004](adr/0004-expression-language.md), [0005](adr/0005-units-in-type-system.md), [0006](adr/0006-numeric-determinism.md) |
| R1-PRAC-1, R1-GEO-3 | No nested definitions or swappable components | R1-7: `use` op, typed slots, `shared` | [0019](adr/0019-nested-definitions-and-slots.md) |
| R1-GEO-4 | `repeat` makes geometry, not elements | R1-8: `element` op | [0020](adr/0020-child-elements.md) |
| R1-PRAC-2, R1-GEO-5, R1-GEO-9 | No materials; layer slicer refuses offsets | R1-9: material slots, layer and profile sets, per-layer sweeps | [0021](adr/0021-materials-and-layer-sets.md), [0015](adr/0015-ifc4-export.md) |
| R1-PRAC-3, R1-GEO-10 | 2D is a section cut only | R1-12: authored 2D ops per view, IFC representation identifiers | [0022](adr/0022-2d-symbols-and-representations.md) |
| R1-PRAC-4 | Authors must write every coordinate as a formula | R1-13: datums, no solver | [0023](adr/0023-datums-authoring-without-solver.md), [0003](adr/0003-declarative-core-no-solver.md) |
| R1-GEO-2, R1-GEO-7, R1-GEO-14, R1-GEO-15 | No transforms, mirror, geometric types or named bindings | R1-10: rigid frames, mirror with handedness, point/vector/frame/path | [0025](adr/0025-geometric-types-and-transforms.md) |
| R1-PRAC-7, R1-GEO-6 | No visibility conditions | R1-11: `when` on every op, `switch` | [0007](adr/0007-geometry-ops-emit-procedural-tier.md) |
| R1-PRAC-8, R1-PRAC-9 | Parameter name is the storage key; no labels or UI | R1-15: stable ids, labels, bSDD URIs, `ui` block | [0024](adr/0024-parameter-identity-labels-ui.md) |
| R1-ARCH-5, R1-LANG-12, R1-SEC-4, R1-PRAC-11, R1-ARCH-13, R1-STD-12 | One `sourceHash` cannot serve readers without an evaluator; hash inputs unclear; bloat | R1-16, R1-20: three hashes, body sharing, bake profile | [0008](adr/0008-always-baked-geometry.md) |
| R1-ARCH-4 | Baked key is hashed and stripped by bake | R1-17: derived key class (replaced in round 2 by R2-3) | [0008](adr/0008-always-baked-geometry.md) |
| R1-SEC-5, R1-STD-9 | Stale state is UX only and lost on export | R1-18: stale state as data (federated rule reversed in round 2 by R2-6) | [0008](adr/0008-always-baked-geometry.md), [0015](adr/0015-ifc4-export.md) |
| R1-STD-4, R1-LANG-10 | Hosting invents a parallel opening relation; void geometry incoherent | R1-6: hello-wall nesting, writer cuts the host | [0010](adr/0010-context-through-declared-inputs.md), [0011](adr/0011-object-interface-anchors-ports-voids.md), [plan](plan.md#hosted-openings-and-who-cuts-the-host) |
| R1-SEC-1, R1-LANG-8 | Unbounded strings, lists, tables, AST depth, booleans | R1-22: normative resource profile | [0026](adr/0026-resource-limits.md) |
| R1-SEC-2, R1-ARCH-12, R1-STD-8 | Fetch-by-URI unspecified; carriage undefined | R1-23: offline-first by digest, policy-gated fetch | [0027](adr/0027-definition-resolution-and-trust.md) |
| R1-SEC-3 | No v1 trust model | R1-24: publisher policy, baked-only default in server/CI (pulling signing into v1 rejected) | [0027](adr/0027-definition-resolution-and-trust.md) |
| R1-SEC-7 | CC-BY output attribution; output licence undefined | R1-25: SPDX plus fixed output grant, legal review | [0028](adr/0028-licence-and-output-grant.md) |
| R1-ARCH-1, R1-GEO-1 | M1 depends on an unproven STEP-free entry | R1-27: M0.5 slice, M1 split, entry rescoped (replaced in round 3 by the public decoder-free API, R3-6) | [plan](plan.md#milestones), [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) |
| R1-ARCH-2, R1-ARCH-3 | One hook misses federation and overlays; `packages/ifcx` would pull in the full wasm | R1-27: one seam in a shared finalize step; injected `Evaluator` | [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md), [plan](plan.md#modules) |
| R1-ARCH-6, R1-ARCH-7, R1-ARCH-11, R1-ARCH-14 | Bindings and scheduling in the IFCX adapter; no perf budget; diagnostics unrouted | R1-27: param-runtime module, budget, diagnostics routing | [0029](adr/0029-runtime-ownership-and-performance.md), [plan](plan.md#performance) |
| R1-ARCH-8 | Collab has a second TS mesher | R1-27: one kernel | [plan](plan.md#modules) |
| R1-ARCH-9, R1-GEO-8 | Joins outside evaluation; wall-join module refuses IFC5 | R1-27: joins as context, IFCX-native join seam in M3 | [0010](adr/0010-context-through-declared-inputs.md), [plan](plan.md#joins) |
| R1-ARCH-10 | No host for IFC export | R1-27: new module in `packages/create` | [0015](adr/0015-ifc4-export.md), [plan](plan.md#modules) |
| R1-ARCH-15 | wasm d.ts, contract test and wheel exposure unplanned | R1-27: M0.5 exit criteria | [plan](plan.md#milestones) |
| R1-STD-2, R1-STD-5 | `Pset_` prefix reserved; generic type; missing relations | R1-28: `IfcxParam_Values`, `IfcRelAssociatesLibrary`, specific types, IFC4.3 | [0015](adr/0015-ifc4-export.md) |
| R1-GEO-11, R1-GEO-12, R1-STD-10 | Boolean robustness unspecified; second implementation covers expressions only | R1-21: param-ts covers records; record-level bit-exact, meshes within tolerance | [0016](adr/0016-conformance-and-second-implementation.md), [0006](adr/0006-numeric-determinism.md) |
| R1-PRAC-5 | No honest path from host tools | Owner instruction: open host exchange contract (writer half rejected) | [0018](adr/0018-importers.md) |
| R1-PRAC-10 | Catalog data in the definition digest | R1-19: separate data packages, row migrations | [0013](adr/0013-versioning-and-distribution.md), [0009](adr/0009-types-instances-and-variant-tables.md) |
| R1-SEC-6, R1-SEC-12 | Security yanks keep evaluating; MCP can publish | R1-24, R1-26: yank reasons, human confirmation | [0013](adr/0013-versioning-and-distribution.md), [0017](adr/0017-authoring-surfaces.md) |
| R1-SEC-8, R1-SEC-9 | Wasm v2 threat model absent; telemetry floated | R1-26: threat model as M4 exit; no telemetry | [0003](adr/0003-declarative-core-no-solver.md), [0013](adr/0013-versioning-and-distribution.md) |
| R1-STD-6, R1-SEC-10, R1-SEC-11 | Unsourced positions; references to material that is not public; broken link | R1-29: positions labelled, open PRs marked unmerged, references removed, link fixed | [0002](adr/0002-ifcx-extension-namespace.md), [0007](adr/0007-geometry-ops-emit-procedural-tier.md), [research 05](research/05-ifcx-ifc-parametrics.md) |
| R1-LANG-14, R1-GEO-13, R1-PRAC-12, R1-PRAC-13, R1-STD-13, R1-STD-14 | Worked example incoherent; scope default; flexing; small IFC fixes | R1-30: rewritten | spec sketch |

### Rejected

- **A writer that produces RFA or GDL files** (R1-PRAC-5, second half). Proprietary
  formats are never written or parsed. Native objects are created only through host public
  APIs by host add-ins that live outside this repository.
- **Pull signing into v1** (R1-SEC-3, one option). The owner's decision to ship signing
  shortly after v1 stands; signing now ships with the distribution work (M5), after v1.0.
  v1 states its trust model instead ([0027](adr/0027-definition-resolution-and-trust.md)).

### Deferred

- **bSI Room, sponsor and IPR route; spec text licence** (R1-STD-10, second half). Owner
  questions Q1 and Q2 in the [plan](plan.md#open-questions-for-the-owner).
- **A second implementation at mesh level** (R1-GEO-12, in part). Record-level conformance
  is the v1 answer ([0016](adr/0016-conformance-and-second-implementation.md)).

## Round 2 (2026-12-04)

### Method

Six lenses with fresh reviewers. Most findings were established by reading this
repository's code, the documents and public sources. These were established by running
something:

- R2-IMP-1 to R2-IMP-12: the second implementer built a provisional evaluator from the
  documents and ran the worked window through it (records, flex values, hashes). Each of
  those findings says which part ran and which part was reasoned. R2-IMP-13 is by reading.
- R2-STD-8: a GUID compression check of a hello-wall path against its IFC GlobalId.
- During editing, the IFC compression of the sketch's example child path and the identity
  namespace UUID were recomputed, and the example digests and child paths were recomputed
  from the files ([examples/](examples/README.md)).

The authoring lens wrote five definitions against the documents; that is a drafting test,
not an execution. Nothing else was built, tested or benchmarked.

### Lenses

| Lens | Id prefix | Blocker | Major | Minor |
|---|---|---|---|---|
| Security and supply chain | R2-SEC | 4 | 9 | 1 |
| Cross-document consistency | R2-CON | 8 | 17 | 2 |
| Second implementer | R2-IMP | 10 | 3 | 0 |
| Authoring (five definitions written) | R2-AUT | 4 | 9 | 3 |
| Delivery and feasibility | R2-DEL | 3 | 6 | 2 |
| Standards conformance | R2-STD | 1 | 11 | 4 |
| **Total** | | **30** | **55** | **12** |

### Rulings

R2-1 altitude (design now, normative text in M0); R2-2 expressions in documents; R2-3
hashes and integrity; R2-4 identity of publishers and keys; R2-5 resource limits; R2-6
federation; R2-7 hosts, voids and interface outputs; R2-8 format additions; R2-9 IFC
export; R2-10 plan and delivery. Every finding was accepted with its fix, adjusted by these
rulings, unless listed under rejected or deferred.

### Findings

| Findings | Summary | Ruling | Applied in |
|---|---|---|---|
| R2-SEC-1, R2-CON-8, R2-DEL-5 | Baked mesh could be swapped while the layer id still verified | R2-3: derived record hashed, mesh payload bound by `outputDigest` (the payload exclusion was withdrawn in round 3, R3-2) | [0008](adr/0008-always-baked-geometry.md), [sketch](spec-sketch.md#hashes) |
| R2-SEC-2, R2-CON-7, R2-IMP-10 | Hashes read as proof of correctness; `outputDigest` coverage undefined; no record schema | R2-3: consistency only, "verified" is local, per-representation digest over stored bytes; record schema to M0 | [0006](adr/0006-numeric-determinism.md), [0008](adr/0008-always-baked-geometry.md), [0016](adr/0016-conformance-and-second-implementation.md), [plan](plan.md#m0-specification-deliverables) |
| R2-CON-1, R2-CON-2, R2-IMP-9 | `inputsHash` domain inconsistent; hash exclusions differ between pins and caches; preimages not exact | R2-3: `inputsHash` allowlist; document and evaluation digests; field-by-field `sourceHash`; byte vectors to M0 | [sketch](spec-sketch.md#hashes), [0024](adr/0024-parameter-identity-labels-ui.md), [0013](adr/0013-versioning-and-distribution.md) |
| R2-CON-11, R2-IMP-2 | Angle base, conversion rounding and signed zero undefined; numeric annex missing | R2-3: radians, `-0` normalised; annex to M0 | [0005](adr/0005-units-in-type-system.md), [0006](adr/0006-numeric-determinism.md), [plan](plan.md#m0-specification-deliverables) |
| R2-SEC-3 | Embedded definitions can claim any publisher | R2-4: names are claims, policies pin digests (authenticated indexes rejected for v1) | [0027](adr/0027-definition-resolution-and-trust.md) |
| R2-SEC-8 | Offline cache poisoning; result caches reuse a sender's bake | R2-4, R2-3: bytes apart from trust, verify on read; caches hold local output only | [0027](adr/0027-definition-resolution-and-trust.md), [0029](adr/0029-runtime-ownership-and-performance.md) |
| R2-SEC-9, R2-CON-12, R2-CON-13, R2-STD-1, R2-STD-2, R2-STD-3 | Schema imports fetched or missing; slug collisions; fixed keys without schema | R2-4: `definitionKey` derived from the id; core schema; generated schemas inlined (round 3: every schema inlined, R3-4) | [0002](adr/0002-ifcx-extension-namespace.md), [sketch](spec-sketch.md#ifcx-carrier), [examples](examples/README.md) |
| R2-SEC-10 | Offline mirror predating a yank | R2-4: limitation stated; revocation snapshots with signing (M5) | [0013](adr/0013-versioning-and-distribution.md), [0027](adr/0027-definition-resolution-and-trust.md) |
| R2-CON-14 | Resolution order and offline arrangement disagree | R2-4: one order, by reference | [sketch](spec-sketch.md#evaluation-and-errors), [0027](adr/0027-definition-resolution-and-trust.md) |
| R2-SEC-4, R2-SEC-5, R2-SEC-6, R2-SEC-7, R2-CON-21, R2-IMP-13, R2-DEL-9 | Kernel work, nested expansion, lookup scans, intake and per-file totals unbounded | R2-5: every expanded `use` charged, meters before allocation, cancellable worker, intake caps, per-file budgets; weights to M0 | [0026](adr/0026-resource-limits.md), [0019](adr/0019-nested-definitions-and-slots.md) |
| R2-SEC-12, R2-CON-9 | Federated rebake denial; stale scope inconsistent | R2-6: owners rebake their own layers; pending or failed status | [0008](adr/0008-always-baked-geometry.md), [plan](plan.md#federation) |
| R2-SEC-11 | Host formula injection | Accepted: bounded parse to typed AST, never interpolated | [0018](adr/0018-importers.md) |
| R2-SEC-13 | Licence laundering through nested parts | Accepted: grant required across dependencies and irrevocable | [0028](adr/0028-licence-and-output-grant.md) |
| R2-CON-3, R2-CON-4, R2-CON-5, R2-CON-6, R2-IMP-11, R2-AUT-2, R2-STD-5 | Host dependency cycle; moves do not stale the host; load vs write cutting; void ownership; no interface outputs; double cut on export | R2-7: `interface.outputs`, three stages, `BodyBase`/`Body`, transforms in `cuts`, writer cuts, uncut export | [0011](adr/0011-object-interface-anchors-ports-voids.md), [sketch](spec-sketch.md#hosts-and-cutting), [0015](adr/0015-ifc4-export.md), [plan](plan.md#hosted-openings-and-who-cuts-the-host) |
| R2-CON-16, R2-IMP-1, R2-AUT-16 | AST shapes conflict; text grammar unspecified | R2-2: `=` text form, one AST node shape, grammar in M0 | [0004](adr/0004-expression-language.md), [sketch](spec-sketch.md#expression-forms), [0017](adr/0017-authoring-surfaces.md) |
| R2-IMP-3, R2-IMP-4, R2-IMP-5, R2-IMP-7 | Builtins, value resolution, evaluation order and transforms underspecified | R2-1: M0 deliverables; contradictions fixed now | [plan](plan.md#m0-specification-deliverables), [sketch](spec-sketch.md#evaluation-and-errors), [0025](adr/0025-geometric-types-and-transforms.md) |
| R2-CON-15, R2-AUT-14 | Licence, slot and output shapes drift | R2-8: one shape each | [0028](adr/0028-licence-and-output-grant.md), [0019](adr/0019-nested-definitions-and-slots.md), [0011](adr/0011-object-interface-anchors-ports-voids.md) |
| R2-CON-17, R2-IMP-6, R2-AUT-6 | Ops and fields undefined; `mirror.of` both scalar and list | R2-8: op catalogue table; field level to M0 | [0007](adr/0007-geometry-ops-emit-procedural-tier.md), [sketch](spec-sketch.md#worked-example-a-casement-window) |
| R2-CON-18, R2-IMP-12 | Window solids overlap; cut symbol unguarded | R2-8: worked example corrected | [sketch](spec-sketch.md#worked-example-a-casement-window), [examples/casement-window.json](examples/casement-window.json) |
| R2-CON-19, R2-AUT-8, R2-STD-13 | Representation shapes and views inconsistent | R2-8: one list shape `{identifier, targetView?, when?, ops}`; swing in `FootPrint`; IFC2x3 gaps | [0011](adr/0011-object-interface-anchors-ports-voids.md), [0022](adr/0022-2d-symbols-and-representations.md) |
| R2-CON-20, R2-IMP-8, R2-AUT-10, R2-AUT-15, R2-STD-8 | Child identity and GlobalIds undefined; paths not UUIDs | R2-8: required op ids, fixed UUIDv5 namespace, compressed GlobalIds, `keyKind: ordinal` | [0012](adr/0012-bounded-iteration-and-generated-identity.md), [0020](adr/0020-child-elements.md), [sketch](spec-sketch.md#generated-identity) |
| R2-CON-22, R2-AUT-1, R2-AUT-3 | No encodings for paths, layer sets; joins unwritable | R2-8: structured value encodings, join record, `clips` | [0021](adr/0021-materials-and-layer-sets.md), [sketch](spec-sketch.md#layer-set-and-join-clips) |
| R2-AUT-4, R2-AUT-7 | Data package and lookup table shapes undefined | R2-8: typed columns with roles and keys | [0009](adr/0009-types-instances-and-variant-tables.md), [sketch](spec-sketch.md#tables-and-data-packages) |
| R2-AUT-5 | No port schema | R2-8: port schema mapped to `IfcDistributionPort` | [sketch](spec-sketch.md#ports), [0011](adr/0011-object-interface-anchors-ports-voids.md) |
| R2-AUT-9, R2-STD-9 | Handedness unreadable; IFC type attributes missing | R2-8, R2-9: reserved `handedness`, `ifc` block, constituent sets | [0010](adr/0010-context-through-declared-inputs.md), [0015](adr/0015-ifc4-export.md), [0021](adr/0021-materials-and-layer-sets.md) |
| R2-AUT-11, R2-AUT-12 | Path parameter, frames and list functions missing | R2-8: arc length, `frameAt` axes, `offsetPath`, `at`, `switch`, `sum`, `flatten`, `isBound` | [0025](adr/0025-geometric-types-and-transforms.md), [0004](adr/0004-expression-language.md) |
| R2-AUT-13 | Datums axis-aligned only | R2-8: named derived frames; scope stated | [0023](adr/0023-datums-authoring-without-solver.md), [0003](adr/0003-declarative-core-no-solver.md) |
| R2-STD-10 | One URI for unlike properties | R2-8: publisher-minted URIs under ISO 23386 | [0024](adr/0024-parameter-identity-labels-ui.md) |
| R2-STD-14, R2-STD-15 | Material path as String; embedded definition bytes unspecified | R2-8: material links typed (round 3: `{ref}` Objects, R3-4); path from digest, hashed bytes stated | [sketch](spec-sketch.md#ifcx-carrier) |
| R2-STD-4, R2-STD-6, R2-STD-7, R2-STD-16 | Typed occurrences without maps; IFC2x3 attribute names; units; IFC2x3 ports | R2-9: maps only for shared bodies, per-schema table, project units, stated losses | [0015](adr/0015-ifc4-export.md) |
| R2-DEL-1, R2-DEL-2, R2-DEL-3, R2-DEL-4 | Seam trace wrong: viewer reloads, pool is STEP-only, mesh injection and rollback unspecified | R2-10: seam corrected, evaluator worker client, `MeshData`, metres | [plan](plan.md#modules), [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) |
| R2-DEL-6 | `IfcCreator` gaps and size budget | R2-10, R2-9: M1d sized L, sibling modules | [plan](plan.md#modules), [0015](adr/0015-ifc4-export.md) |
| R2-DEL-7 | Collab mesher removal needs changeset and snapshot | R2-10: delete with no replacement | [plan](plan.md#modules), [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) |
| R2-DEL-8, R2-CON-10 | Performance numbers unfounded; mesh sharing read as evaluation dedup | R2-10: targets after M0.5; occurrence work and shared meshing apart | [plan](plan.md#performance), [0029](adr/0029-runtime-ownership-and-performance.md) |
| R2-DEL-10, R2-CON-23, R2-CON-24 | Sequencing: second-author dependency, spike without fallback, gates missing prerequisites | R2-10: `param-ts` parity at M4, gates per milestone (the spike and its no-go path were replaced in round 3, R3-6) | [plan](plan.md#milestones), [0016](adr/0016-conformance-and-second-implementation.md) |
| R2-DEL-11 | Cut owner-chosen scope; split M1a | R2-10: split accepted as M1a to M1d; cuts rejected | [plan](plan.md#milestones) |
| R2-CON-25 | Authoring and import promises uneven | R2-10: v1 confirmation, signing after v1.0, grips from datums, table editor scope | [0017](adr/0017-authoring-surfaces.md) |
| R2-CON-26, R2-CON-27 | Closure claims vs proposed status; dangling evidence labels | R2-10: "ruled, awaiting owner review"; status vocabulary; stable ids | [plan](plan.md#ruled-awaiting-owner-review), [adr/README](adr/README.md), this file |
| R2-STD-11 | ISO 16757 and ISO 23387 not cited | R2-10: prior art cited after checking public catalogue entries | [plan](plan.md#prior-art-and-incumbents), [0018](adr/0018-importers.md) |
| R2-STD-12 | Proposals presented as IFCX features | R2-10: own record schema aligned with open, unmerged IFC5 proposals | [README](README.md), [0007](adr/0007-geometry-ops-emit-procedural-tier.md), [sketch](spec-sketch.md#ifcx-carrier) |
| R2-SEC-14 | Plan exposes implementation paths | Rejected | below |

### Rejected

- **Keep implementation paths and milestones out of the plan** (R2-SEC-14). This is the
  project's own public repository; implementation plans belong in it.
- **Cut datums, the flow round trip, MCP tools, the host exchange contract and IFC2x3 from
  v1** (R2-DEL-11, first half). The owner chose these. They move off the critical path
  instead: datums to M2, the rest to M5.
- **Authenticated indexes in v1** (R2-SEC-3, one option). Signing ships with the
  distribution work (M5), after v1.0, by owner decision; [0027](adr/0027-definition-resolution-and-trust.md) states the v1 limits.

### Deferred

- **Layer-priority wall cleanup** (R2-AUT-3, in part). v1 walls meet with plane clips
  ([0021](adr/0021-materials-and-layer-sets.md)).
- **A general fold** (R2-AUT-12, in part). `sum`, `flatten` and `map` cover the written
  cases; a fold would need its own cost rule.
- **A second implementation at mesh level** (as in round 1).
- **An ISO 16757 importer** (R2-STD-11, second half). Named as a candidate in
  [0018](adr/0018-importers.md), not scheduled.

## Round 3 (2026-12-04)

### Method

Six lenses with fresh independent reviewers. Two lenses ran things; the others read this
repository's code, the documents and public sources.

| Lens | Id prefix | How | Blocker | Major | Minor |
|---|---|---|---|---|---|
| Security and supply chain | R3-SEC | reading; 2 round 2 findings closed | 5 | 7 | 1 |
| Cross-document consistency | R3-CON | reading, plus a canonicalisation check of the IFCX example (101 comparisons) | 5 | 18 | 2 |
| Second implementer | R3-IMP | a prototype written from the documents, run on the examples | 2 | 6 | 1 |
| Validation | R3-VAL | ifc-lite's parser and the public bSI reference validator, run on the IFCX example | 2 | 1 | 4 |
| Strategy and adoption | R3-STR | reading; market facts checked on public web pages | 2 | 9 | 3 |
| Delivery and feasibility | R3-DEL | code reading | 2 | 10 | 5 |
| **Total** | | | **18** | **51** | **16** |

Finding ids are `R3-<LENS>-<n>`, `n` being the finding's number in its lens.

### Rulings

R3-1 release cut (proposed, awaiting owner review); R3-2 hashes simplified; R3-3 hosts
(v1.1); R3-4 IFCX carrier and validation; R3-5 security remainder; R3-6 delivery; R3-7
strategy. Every finding was accepted with its fix, adjusted by these rulings, unless listed
under deferred. None was rejected.

### Findings

| Findings | Summary | Ruling | Applied in |
|---|---|---|---|
| R3-STR-2, R3-CON-21 | Nine milestones with no cut; exits depend on later features; signing mislabelled | R3-1: v1.0 catalog products (M0 to M1d) announced first; v1.1 to v1.3 per class; release line on every ADR and sketch section | [plan](plan.md#releases), [sketch](spec-sketch.md#releases), [adr/README](adr/README.md), [examples](examples/README.md) |
| R3-SEC-1, R3-DEL-2, R3-DEL-6, R3-CON-2 | Payload excluded from layer hashing allowed substitution; one path could name several payloads | R3-2: payloads hashed as layer data; baked path from `outputDigest`; body key a cache key only | [0008](adr/0008-always-baked-geometry.md), [sketch](spec-sketch.md#hashes) |
| R3-SEC-2, R3-SEC-15, R3-CON-1 | Hashes read as proof of freshness or origin | R3-2: three statements (byte consistency, input match, local output comparison); what a non-evaluating reader can and cannot detect | [0008](adr/0008-always-baked-geometry.md), [sketch](spec-sketch.md#hashes), [README](README.md), [0016](adr/0016-conformance-and-second-implementation.md) |
| R3-CON-3, R3-SEC-8, R3-IMP-1, R3-IMP-2, R3-IMP-3, R3-IMP-7 | Preimages missed packages, use sites, profile and handedness; metadata stripped by key name | R3-2: `sourceHash` and body key widened; metadata stripped at schema locations | [sketch](spec-sketch.md#hashes), [0029](adr/0029-runtime-ownership-and-performance.md) |
| R3-IMP-8, R3-DEL-7, R3-DEL-8, R3-CON-13, R3-IMP-5, R3-VAL-4 | Metadata repin fails validation; two verify sites of four; two hash forms; a wrong example hash | R3-2: recheck rule; one verifier at four sites; `rust/param` owns hashes, `sha256-<hex>` everywhere; examples regenerated by computing them | [0008](adr/0008-always-baked-geometry.md), [0013](adr/0013-versioning-and-distribution.md), [examples](examples/README.md) |
| R3-CON-4, R3-CON-16, R3-CON-22, R3-SEC-12, R3-SEC-14 | Host writes need authority the opening owner lacks; split decisions between `Body` and `BodyBase`; legacy cut hosts | R3-3: cut pending; uses of `Body` and `BodyBase`; `baseKnown`; upright hosts; baked-only export | [sketch](spec-sketch.md#hosts-and-cutting), [0011](adr/0011-object-interface-anchors-ports-voids.md), [0015](adr/0015-ifc4-export.md), [plan](plan.md#hosted-openings-and-who-cuts-the-host) |
| R3-VAL-1, R3-VAL-2, R3-VAL-3, R3-VAL-6, R3-VAL-7, R3-CON-5, R3-CON-12, R3-SEC-9, R3-IMP-9 | Validator errors on material links and missing schemas; non-serving imports; type edge key; root definition; empty meshes | R3-4: `{ref}` Objects; every schema inlined; class-named type edge; definition under the project; real meshes; validators regenerate schemas | [0002](adr/0002-ifcx-extension-namespace.md), [0009](adr/0009-types-instances-and-variant-tables.md), [sketch](spec-sketch.md#ifcx-carrier), [examples](examples/README.md) |
| R3-VAL-5 | Parameter values never reach properties in ifc-lite | R3-4: M1a work item | [plan](plan.md#milestones), [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) |
| R3-SEC-3, R3-SEC-10, R3-CON-7 | Pins chosen by the file; denials lost on refresh; conflicting trust rules | R3-5: one trust policy, pins provisioned outside model data, sticky denials | [0027](adr/0027-definition-resolution-and-trust.md), [0013](adr/0013-versioning-and-distribution.md) |
| R3-SEC-4, R3-SEC-6, R3-SEC-7, R3-CON-20 | Peak memory, key-cell work and aggregate intake unbounded; watchdogs read as conformance | R3-5: hard peak-memory limit, charged key cells, intake caps, semantic counters apart from watchdogs | [0026](adr/0026-resource-limits.md), [0016](adr/0016-conformance-and-second-implementation.md) |
| R3-SEC-13, R3-STR-5 | Grant without rights evidence; nothing for the manufacturer | R3-5: rights evidence for actual dependencies; mandatory catalog fields that survive export | [0028](adr/0028-licence-and-output-grant.md), [0009](adr/0009-types-instances-and-variant-tables.md), [0015](adr/0015-ifc4-export.md), [plan](plan.md#adopters) |
| R3-DEL-1, R3-DEL-3, R3-CON-18 | STEP fallback unreachable for IFCX; spike opens crate-private surface while a public API exists | R3-6: public decoder-free API; M0 wasm32 check; fallback deleted; revolve tessellated in `rust/param` | [plan](plan.md#modules), [0007](adr/0007-geometry-ops-emit-procedural-tier.md), [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) |
| R3-DEL-4, R3-DEL-5 | Rollback against "keep the stored body"; missing `await`; double render | R3-6: degrade to baked plus diagnostic; `return await`; stale nodes dropped before extraction | [plan](plan.md#modules), [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md) |
| R3-DEL-9, R3-DEL-10 | Derived records conflict in merges; seed copies payloads | R3-6: merge marks stale; scope rule; seed strips payloads | [plan](plan.md#modules), [0008](adr/0008-always-baked-geometry.md), [sketch](spec-sketch.md#federation-and-merge) |
| R3-DEL-11, R3-DEL-12 | No PR order or gates in M0.5; sizes off | R3-6: ordered PR list with gates; sizes re-estimated; risk reducers in M0 | [plan](plan.md#m05-pull-requests) |
| R3-DEL-13 to R3-DEL-17, R3-CON-24 | Stale line references; orphaned type member; loaders without an evaluator; weekly pins; probe harness | R3-6: references corrected; listed in the plan | [plan](plan.md#modules) |
| R3-CON-6, R3-CON-8, R3-CON-9, R3-CON-10, R3-CON-11, R3-IMP-4, R3-CON-14, R3-IMP-6, R3-CON-15 | Package pins, key order, source vs canonical form, slot scope, unkeyed repeats, door handing, window cut glazing | R3-6: catalog packages pinned by the type node; table `keys`; `form`; slot precedence; `key` optional without children; handing from one transform; glazing per sash | [sketch](spec-sketch.md#tables-and-data-packages), [0009](adr/0009-types-instances-and-variant-tables.md), [0019](adr/0019-nested-definitions-and-slots.md), [0012](adr/0012-bounded-iteration-and-generated-identity.md), [examples](examples/README.md) |
| R3-CON-25 | Review workflow and "private" wording in design text | Writing rules: crate-private; review log kept in this file | [0014](adr/0014-ifcx-native-authoring-in-ifc-lite.md), [plan](plan.md#modules) |
| R3-STR-1, R3-STR-3, R3-STR-9 | No adopter, no outcome measures, IfcOpenShell not asked | R3-7: Adopters section; five outcomes; IfcOpenShell review request at M0 | [plan](plan.md#adopters), [plan](plan.md#outcomes) |
| R3-STR-4, R3-STR-6, R3-STR-11 | Incumbents missing; host add-ins unowned; "day one" content claim | R3-7: CADENAS and ISO 16757 / VDI 3805 positioned from public sources; add-ins an external dependency; contract schema draft at M1b | [plan](plan.md#prior-art-and-incumbents), [0018](adr/0018-importers.md) |
| R3-STR-7, R3-STR-8, R3-STR-10 | PR #130 authorship undisclosed; bSI hears late; engineering risks only | R3-7: disclosure; IFC5 divergence risk; informal engagement at M0.5; evidence gate; ranked strategic risks | [plan](plan.md#buildingsmart-proposal-gate), [plan](plan.md#strategic-risks), [README](README.md) |
| R3-STR-12, R3-STR-13, R3-STR-14 | Unsupported claims; proposed ADRs read as ratified; evaluator tied to ifc-lite's build | R3-7: claims narrowed or marked unverified; ratification before external circulation (Q7); standalone crate, npm package and wheel | [0003](adr/0003-declarative-core-no-solver.md), [plan](plan.md#open-questions-for-the-owner), [0016](adr/0016-conformance-and-second-implementation.md) |
| R3-SEC-5, R3-SEC-11 | Nested expansion; host formula injection | Closed by the reviewer; a conformance case kept, literals and identifiers added to the no-interpolation rule | [0026](adr/0026-resource-limits.md), [0018](adr/0018-importers.md) |

### Established by running

- The reviewers ran ifc-lite's parser (built `packages/ifcx` dist) and the bSI reference
  validator (buildingSMART/IFC5-development at 1a63082) on the IFCX example (R3-VAL), and a
  prototype evaluator on every example definition (R3-IMP): scalar flex expectations of the
  window, door, elbow and stair matched; hashes, child paths and digests were recomputed.
- After editing, both IFCX example files were run again: reference validator single-file
  load with zero errors each; ifc-lite parser entity, type link and mesh counts; and a
  recomputation script over every digest, content path, stamp and generated child path
  (`catalog-products.ifcx` 51 checks, `casement-in-wall.ifcx` 46 checks, 0 failures). The
  exact commands and output are in [examples/README.md](examples/README.md#what-was-run).
- Everything else, including all code references in the plan, was established by reading.
  Incumbent facts come from public web pages cited in the [plan](plan.md#prior-art-and-incumbents).

### Deferred

- Detail findings against the v1.2 and v1.3 drafts (R3-CON-17, R3-CON-19 and similar):
  open points in [examples/README.md](examples/README.md#open-points), specified when those
  releases are planned. The railing's default gap (R3-CON-23) was fixed.
- Performance targets: set from M0.5 measurements.

### State after round 3

Demonstrated by running: both example IFCX files pass the public reference validator with
zero errors through single-file load; their hashes, content paths and generated child
paths were recomputed by script from the files alone; the scalar flex cases of the window,
door, elbow and stair were reproduced by an independent prototype written from the
documents. Unproven: no evaluator exists, so no definition has been evaluated by
`rust/param` and the example meshes are an illustrative bake; revolve tessellation and the
wasm32 behaviour of the public geometry API wait for M0; the MEP type link
(`catalog-products.ifcx`) does not resolve in ifc-lite until M1a; no performance has been
measured. The release cut and every `proposed` ADR await owner review.
