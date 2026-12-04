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
expression language with a strict error model, datums for placing geometry without a solver,
and a graph of geometry operations (including nested definitions, child elements, materials
and authored 2D symbols). The operations emit procedural records in ifcx-param's own record
schema, aligned with open, unmerged IFC5 proposals; those records are internal to the
evaluator and are not an IFCX feature. No constraint solver and no executable code are
needed to evaluate a definition, and a normative resource profile bounds what evaluation
may cost. Every placed instance stores its evaluated geometry as meshes, with an
`inputsHash`, a `sourceHash` and one `outputDigest` per representation, so any IFCX reader
can display it and detect stale geometry without an evaluator. The hashes prove
consistency, not correctness. Types and instances use IFCX `inherits`; every parameter is
its own attribute, typed by a schema generated locally per definition and inlined in the
file. Instances pin `definition@version` plus a document digest; definitions resolve
offline-first by digest and upgrades run declarative migrations. A Rust reference
evaluator and an independent TypeScript evaluator are checked against a shared suite,
bit-exact down to procedural records.

## Documents

| Document | Purpose |
|---|---|
| [plan.md](plan.md) | Goals, prior art, architecture (modules and seams), milestones M0 to M6 with M0 specification deliverables, performance cases, risks, owner questions |
| [spec-sketch.md](spec-sketch.md) | Names, keys, hash preimages and rules on a worked window example |
| [examples/](examples/README.md) | Example definitions (window, door, catalog package, handle, pipe elbow; draft wall, railing, stair) and one IFCX file |
| [adr/](adr/README.md) | 29 architecture decision records (MADR 4) |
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
