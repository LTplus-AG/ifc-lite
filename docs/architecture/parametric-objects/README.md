# ifcx-param: parametric building products for IFCX

Status: proposal draft, December 2026. Owner: Louis Trümpler. Design only; no evaluator
exists yet. Decisions changed during review await owner ratification
([ADRs](adr/README.md)).

ifcx-param is a proposed open format for parametric building products, such as basins, pipe
fittings, doors and windows. A definition is one JSON document: typed inputs with units,
variant tables, a small expression language designed to always terminate, and a list of
geometry operations. There is no constraint solver and no executable code, so two
implementations given the same inputs are required to compute the same numbers.

Definitions travel inside IFCX as an optional extension under the publisher prefix
`ifclite::param::`, to be renamed if buildingSMART adopts it. Every successfully evaluated
object also stores its evaluated mesh, so a reader that ignores the extension still shows
the stored geometry, and the planned IFC4 export can work from that stored data.

What is new: product logic that any tool can evaluate, including in a browser, to be
checked by a public conformance suite rather than by one vendor's runtime.

Status: design only. A Rust reference evaluator and an independent TypeScript evaluator are
planned; neither exists. The two example IFCX files load with zero errors in the
buildingSMART IFCX reference validator ([what was run](examples/README.md#what-was-run)).
The first release covers catalog products.

What we ask of buildingSMART now: feedback from the IFC5/IFCX group on carrying parametric
definitions as an optional extension, and guidance on namespace, schema registration and
the route to a formal proposal ([proposal](proposal.md#what-we-ask-of-buildingsmart-now)).
We will not seek adoption until an implementation outside ifc-lite passes the suite.

## Documents

| Document | For | Contents |
|---|---|---|
| [proposal.md](proposal.md) | standards readers | Problem, scope, design on one page, relation to IFC5, bSDD, IDS, ISO 16757, ISO 23387, ETIM MC; conformance, licence, outcomes, risks, the ask |
| [spec-sketch.md](spec-sketch.md) | implementers | Glossary, data shapes, lowering, hashes, limits, worked examples |
| [adr/](adr/README.md) | reviewers | 18 decisions for the standard and 3 for ifc-lite, MADR 4 |
| [examples/](examples/README.md) | implementers | Definitions, data packages, two IFCX files, the scripts that generate and check them |
| [implementation.md](implementation.md) | ifc-lite contributors | Modules, seams, code paths, milestones M0 to M6, first pull requests, risks |
| [review-log.md](review-log.md) | everyone | Four review rounds: who looked at what, what ran, what changed |
| [research/](research/) | background | Seven source reports on Revit, GDL, BricsCAD, CATIA, IFC5, ifc-lite and content ecosystems |

## Releases

One specification, released in stages. Each release has its own conformance suite subset.

| Release | Scope | Milestones |
|---|---|---|
| **v1.0** catalog products | Definitions, typed and optional values, tables and data packages, `lookup`, classification, ports, envelopes, materials, nested `use`, `element`, `repeat` that produces no child elements, geometric types, hashes, baked geometry, resolution, resource profile, IFC4 and IFC4.3 export | M0, M0.5, M1a to M1d |
| v1.1 hosted openings | Host context, voids, `BodyBase`/`Body` cutting, keyed `repeat` producing shared-use children, view cut, authored 2D, datums | M2 |
| v1.2 layered and linear systems | Paths, layer sets, profile sets, joins (design direction only) | M3 |
| v1.3 generative assemblies | `repeat` over `element`, frame datums from expressions (design direction only) | M4 |

Distribution work (static index, yanks, upgrade tool, signing, IFC2x3 export) is M5, after
v1.0. The buildingSMART proposal (M6) waits for the
[evidence gate](proposal.md#evidence-gate). The release cut awaits owner ratification.
