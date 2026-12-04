# ifcx-param: parametric objects for IFCX (proposed)

Status: proposed, December 2026. Owner: Louis Trümpler.

`ifcx-param` is an open format for parametric building objects: doors, windows, fittings,
walls, railings, stairs, curtain walls. It is carried as an optional IFCX extension under
the publisher prefix `ifclite::param::`, to be renamed if buildingSMART adopts it, and is
implemented first in ifc-lite. It is not a Revit family clone. It keeps what worked across
Revit, Archicad GDL, Allplan PythonParts, BricsCAD, CATIA, Onshape FeatureScript and ETIM MC,
and drops what failed.

## One-paragraph summary

A definition declares typed, unit-aware inputs with stable ids, variant tables, a total
expression language with a strict error model, and a graph of geometry operations
(including nested definitions, child elements and materials). The operations emit
procedural records in ifcx-param's own record schema, aligned with open, unmerged IFC5
proposals, one of which (IFC5-development PR #130) is the owner's own open proposal; those
records are internal to the evaluator and are not an IFCX feature. No constraint solver and
no executable code are needed to evaluate a definition, and a normative resource profile
bounds what evaluation may cost. Every placed instance stores its evaluated geometry as
meshes, with an `inputsHash`, a `sourceHash` and one `outputDigest` per representation. Any
IFCX reader can display it; a reader without an evaluator can detect raw input changes on
the node, and an evaluator detects the rest. The hashes show byte consistency and input
match, not correctness. Types and instances use IFCX `inherits`; every parameter is its own
attribute, typed by a schema generated per definition and inlined in the file with every
other schema it uses. Instances pin `definition@version` plus a document digest;
definitions resolve offline-first by digest under locally provisioned pins. A Rust
reference evaluator and an independent TypeScript evaluator are checked against a shared
suite, bit-exact down to procedural records.

## Releases

| Release | Scope | Milestones |
|---|---|---|
| **v1.0** (announced first) | Catalog products: definitions, tables and data packages, ports, materials, nested definitions, baked geometry with hashes, trust, IFC4 and IFC4.3 export | M0 to M1d |
| v1.1 | Hosted openings, voids and cutting, authored 2D, datums | M2 |
| v1.2 | Layered and linear systems, joins (design direction) | M3 |
| v1.3 | Generative assemblies (design direction) | M4 |

Signing ships with the distribution work (M5), after v1.0. The buildingSMART proposal waits
for an evidence gate ([plan](plan.md#buildingsmart-proposal-gate)).

## What has been run

No evaluator exists yet. Both example IFCX files were run through ifc-lite's parser and the
public bSI reference validator (single-file load with inlined schemas: zero errors), and
their hashes, content paths and generated child paths were recomputed by script from the
files alone ([examples/README.md](examples/README.md#what-was-run)). An independent
prototype, written from the documents, reproduced the scalar flex expectations of the
window, door, elbow and stair examples as they stood before the round 3 edits; the
wall-hung basin was added later and has not been through it. In ifc-lite the
`catalog-products.ifcx` type link does not resolve yet, because ifc-lite treats only
architectural classes as types; that is an M1a work item.

## Documents

| Document | Purpose |
|---|---|
| [plan.md](plan.md) | Releases, prior art and incumbents, adopters, goals and outcomes, architecture (modules and seams), milestones M0 to M6, performance cases, risks, owner questions |
| [spec-sketch.md](spec-sketch.md) | Names, keys, hash preimages and rules, per release, on worked examples |
| [examples/](examples/README.md) | v1.0 examples (wall-hung basin, pipe elbow, handle, catalog packages, `catalog-products.ifcx`), the v1.1 preview (window, door, `casement-in-wall.ifcx`) and v1.2/v1.3 drafts |
| [adr/](adr/README.md) | 29 architecture decision records (MADR 4), each with its release |
| [hillclimb.md](hillclimb.md) | Review rounds: charter, findings with stable ids, rulings |
| [research/](research/) | Seven source reports the decisions are based on |

## Research reports

1. [Revit families](research/01-revit-families.md)
2. [Archicad GDL, PARAM-O, Allplan PythonParts](research/02-gdl-pythonparts.md)
3. [BricsCAD parametric components, AutoCAD dynamic blocks](research/03-bricscad-autocad.md)
4. [CATIA, mechanical CAD and code-CAD](research/04-catia-mcad-codecad.md)
5. [IFC5/IFCX and earlier parametrics in IFC](research/05-ifcx-ifc-parametrics.md)
6. [ifc-lite today and where a runtime plugs in](research/06-ifclite-seams.md)
7. [Content ecosystems and evaluation runtimes](research/07-ecosystem-runtime.md)

The reports were written from public sources. Claims they could not source are marked
unverified in place.
